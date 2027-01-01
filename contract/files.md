# Files

The `files` service keeps the platform's files: the bytes in the owner's Google Drive (under
one folder, `personal-hub/`), or on a local disk as the local stand-in; the list of them in its
own database. Services store and read files through it; the owner reaches every file through
the gateways and the file route behind the login (`docs/architecture.md`).

## Callers and their identity

Every request to files says who calls in `Authorization: Bearer <token>`:

- **A service:** its `SERVICE_TOKEN`, written into its env file by `bin/add-service`
  (`bin/service-token <name>` prints it again at any time).
- **The owner:** `OWNER_TOKEN`. The platform adds it, never a browser: login-check puts it on
  requests through the file route after checking the login token; gateway-admin puts it on
  its requests to the subgraphs of the platform's services (files, shares), Admin MCP's
  through its private entry included.

A token is `<caller>.<signature>`, where `<caller>` is a service name (`[a-z][a-z0-9_]*`, the
name given to `bin/add-service`) or `owner`, and `<signature>` is the base64url encoding (no padding) of
`HMAC-SHA256(key = SERVICE_TOKEN_SECRET, message = "personal-hub:" + <caller>)`. A platform
service checks a token by computing the same signature (in constant time): nothing is stored,
and a new `SERVICE_TOKEN_SECRET` replaces every token. Only the platform (`.env`) and the
services that check tokens (files, shares, platform services) know the secret:
`bin/services` writes it into their settings (`var/services/<name>.env`) as
`SERVICE_TOKEN_SECRET` (with `bin/add-service <name> <env file> --checks-tokens`).

No token, a malformed one or a wrong signature: 401. A valid caller without access: 403.
Not checked: `/health`, `/metrics`, and the subgraph's `{ _service { sdl } }` (the schema is not
data; `bin/compose-schema` reads it without a token).

## Paths and folders

- A path is `<folder>/<rest>`: UTF-8, segments separated by `/`, no empty segment, no `.` or
  `..`, no leading or trailing `/`, at most 1024 bytes. The folder is the first segment.
- In Google Drive a path is `personal-hub/<path>`; on the local disk, `<root>/<path>`.
- A file has a path (unique among the files not deleted) and an id (UUIDv7) that stays the same
  when it is moved or replaced.
- Directories exist when created (`PUT /directories/…`, `createDirectory`) or when a file is in
  them; an empty one is listed too. In Google Drive each is a folder; one deleted there by hand
  goes with the next scan (unless a file is still recorded below it).

## Who may read and write

- **A service** reads and writes its own folder (`<service>/…`).
- **Shared folders** are granted with labels on the service's main container (the one with
  `personal-hub.subgraph`, whose value is the service's name):
  - `personal-hub.files.read=<folder>,<folder>`: read;
  - `personal-hub.files.write=<folder>,<folder>`: read and write;
  - `*` as a folder: every folder (for read only, and only for shares).
  - A folder is `*` or a name of a-z, 0-9, `_` and `-`; anything else is left out with a
    warning.
- `bin/compose-schema` collects the labels of the running containers and writes
  `var/access/files.json`, which files reads (it mounts the platform's `var/access/` folder,
`/opt/personal-hub/var/access` on the server, and re-reads the file when it changes):

  ```json
  { "services": { "wornways": { "read": ["activities"], "write": [] },
                  "shares": { "read": ["*"], "write": [] } } }
  ```
- **The owner** reads and writes every folder.
- **`inbox`** is the owner's folder for uploads from Claude ("Uploads" below): no service gets it
  as its own (`bin/add-service` refuses the name) and no label should grant it.

## HTTP API (the bytes)

On the platform network only, port 8080. Responses with a body are JSON unless they are the
file itself. A file's JSON:

```json
{ "id": "01a2…", "path": "wornways/videos/2026-11.mp4", "size": 3165708,
  "mediaType": "video/mp4", "sha256": "…", "createdAt": "…", "updatedAt": "…" }
```

`sha256` is empty for a file Google Drive knows only an MD5 checksum of: one a Google Takeout put
there. Its `ETag` is that MD5, and it is read from Drive each time, not from files' cache.

| Request | Does | Answers |
|---|---|---|
| `PUT /files/<path>` | Creates or replaces the file with the request body (streamed). `Content-Type` is the media type (`application/octet-stream` if missing). `If-None-Match: *` refuses to replace. | 201 created / 200 replaced, the file's JSON; 409 if the path is a directory; 412 with `If-None-Match: *` and an existing file; 413 over the size limit (`FILES_MAX_SIZE`, default 5 GB) |
| `GET /files/<path>` | The bytes, streamed; `Range` (one range) gives 206. Headers: `Content-Type`, `Content-Length`, `Last-Modified`, `ETag` (`"<sha256>"`, or the MD5 when there is none), `X-File-Id`, `X-File-Path` (the path, each segment percent-encoded as UTF-8, so any name fits a header), `Accept-Ranges: bytes`. | 200 / 206 / 404 / 416 |
| `HEAD /files/<path>` | The same headers, no body. | 200 / 404 |
| `DELETE /files/<path>` | Soft delete (restorable for 30 days, then purged). | 204 / 404 |
| `GET /ids/<id>`, `HEAD /ids/<id>` | As `/files/<path>`, by id. | as above |
| `GET /list/<directory>?deep=true&after=<cursor>&limit=<n>` | The directory's entries, `deep` for every level below; `limit` default and maximum 1000. `<directory>` may be a folder (`activities`). | 200 `{ "items": [ { "type": "file", …the file's JSON } , { "type": "directory", "path": "…" } ], "next": "<cursor or null>" }`; 404 |
| `POST /move` `{ "from": "<path>", "to": "<path>", "overwrite": false }` | Moves a file (keeps its id); needs write access to both. With `"overwrite": true` a file at `to` is soft-deleted first (restorable like any deleted file). Onto itself: nothing happens. | 200 the file's JSON / 404 / 409 if `to` exists (without `overwrite`) or is a directory |
| `POST /copy` `{ "from": "<path>", "to": "<path>", "overwrite": false }` | Copies a file (a new id); read access to `from`, write to `to`. `overwrite` as for move. | 200 / 404 / 409 |
| `PUT /directories/<path>` | Creates a directory (and its parents). | 201 / 200 if it exists |
| `HEAD /directories/<path>` | Whether a directory exists. | 200 / 404 |
| `DELETE /directories/<path>` | Soft-deletes the directory and everything in it; in Google Drive its folder goes to the trash. Refused, with nothing deleted, in the rare case Drive will not let the hub trash the folder (a file in it someone else owns). | 204 / 404 / 409 `folder_has_foreign_files` |

Errors: `{ "error": "<code>", "message": "…" }` with codes `invalid_path`, `unauthenticated`,
`forbidden`, `not_found`, `conflict`, `folder_has_foreign_files`, `left_storage`,
`precondition_failed`, `too_large`, `range`.

### Google Drive: full access, only inside the hub's folder

The connection has full Drive access (scope `drive`): with less, the hub cannot see files the
owner adds to its folder by hand (checked 2026-12-13 for `drive.file`, `drive.item` and a folder
picked in Google's file picker). files still works only inside its root folder
(`personal-hub/`): it touches a Drive object only when it created it or found it under the root,
and refuses anything else before calling Drive. The one look outside is finding the root folder
by its name in My Drive.

What the owner changes by hand in the hub's folder is brought in by a scan (every hour, and
`scanDrive`):

- a file added: registered at the path its folders give it (`files.file.created`); a folder
  made: a directory;
- a file moved or renamed inside the folder: moved (`files.file.moved`), unless another file
  holds that path;
- a file trashed in Drive: deleted (`files.file.deleted`), restorable (restoring takes it out of
  Drive's trash);
- a file moved out of the folder or deleted for good: deleted, not restorable
  (`restoreFile` answers `left_storage`; the purge leaves the owner's Drive alone for it);
- a deleted file taken out of Drive's trash by hand: restored (`files.file.restored`).

The whole folder takes minutes once it holds many files. `scanDrive(directory)` reads only one
directory and what is below it: it adds, moves and restores, and leaves what is missing there to the
whole scan. Who waits for an answer (a rule, for 30 seconds) gives a directory.

Left out: Google Docs, Sheets and the like (no file to keep), files directly in the root folder,
names that are not valid paths.

### The file route (the owner, from the browser)

The admin app uses the same requests on its own address: `admin.<domain>/files/…` and
`/ids/…`. The route is declared with labels on files' main container (in the platform's
`services/files.yaml`, which runs files as a platform service); the proxy
asks login-check first (the `login-check@docker` middleware, defined by the platform), which
checks the login token as gateway-admin does and passes the request on with
`Authorization: Bearer <OWNER_TOKEN>` in place of the login token:

```yaml
traefik.enable: "true"
traefik.http.routers.files.rule: Host(`${ADMIN_HOST}`) && (PathPrefix(`/files/`) || PathPrefix(`/ids/`))
traefik.http.routers.files.priority: "100"
traefik.http.routers.files.middlewares: login-check@docker
traefik.http.services.files.loadbalancer.server.port: "8080"
```

Only routes behind `login-check@docker` may be added on the admin address, and only for bytes that
do not belong in GraphQL: files' own, and the thumbnails of photos (`/thumbnails/<id>.webp`, only
`GET`, in `services/photos.yaml`). No token: 401; another account: 403.

### Uploads (one-use URLs into `inbox/`)

How a file attached to a chat with Claude reaches the hub: an MCP tool cannot carry bytes, but
Claude's code sandbox can send a file over HTTPS (it needs the API address in the owner's
claude.ai "Allowed websites").

1. `createUploadUrl(name, mediaType)` (GraphQL, the owner only; the tool `files_upload_url`)
   answers `{ url, path, expiresAt }`:
   - `url` is `<FILES_UPLOAD_URL>/<token>`. `FILES_UPLOAD_URL` is
     `https://<API_HOST>/uploads`; when it is empty the answer is the userError `NOT_CONFIGURED`.
   - The token is 32 random bytes, base64url. files keeps only its sha256 (table
     `upload_grants`), with the path, the media type, the expiry (15 minutes) and when it was
     used.
   - `path` is fixed when the URL is made: `inbox/<name>`, or `inbox/<stem> (2).<ext>`,
     `(3)` … when a file, a directory or another open URL holds the name. `name` is one path
     segment (no `/`), or the answer is the userError `INVALID_PATH`.
2. `PUT <url>` with the bytes as the body (`curl -T <file> -H 'Content-Type: …' <url>`):
   - **201** with the file's JSON. The file is the owner's, created as any other
     (`files.file.created`). Its media type comes from `Content-Type`. When that is missing or
     the generic `application/octet-stream`, it comes from the URL's `mediaType`, or else stays
     `application/octet-stream`.
   - **401** `unauthenticated` for an unknown, used or expired token. The token is checked and
     used up **before** the body is read: one try per URL, a broken upload needs a new one.
   - **409** `conflict` when the path was taken after the URL was made. An upload never
     replaces a file.
   - **413** `too_large` over `FILES_UPLOAD_MAX_SIZE` (default 200 MB; the general limit stays
     `FILES_MAX_SIZE`).
3. The owner, or Claude with `moveFile` (`files_move`), moves the file from `inbox/` to where it
   belongs. Nothing empties `inbox/` on its own. The daily purge forgets grants 7 days after
   they expire.

The route is files' own labels, on the public API address. It has no login, because the token
is the credential:

```yaml
traefik.http.routers.files-uploads.rule: Host(`${API_HOST}`) && PathPrefix(`/uploads/`) && Method(`PUT`)
traefik.http.routers.files-uploads.service: files
```

The admin address stays login-only.

## GraphQL (the list)

An admin subgraph (`personal-hub.subgraph=files`), for the admin app, Claude and other
services:

- `File` is an entity (`@key(fields: "id")`): `id`, `path`, `folder`, `name`, `size`,
  `mediaType`, `sha256`, `createdAt`, `updatedAt`, `deletedAt`, `restorable` (false for a file
  that left the hub's Drive folder by hand). Another service's type points
  to a file with `file: File` (a federation reference) and the gateways fill in the rest.
- Queries: `files(folder, prefix, first, after)`, `file(id)`, `fileByPath(path)`, `folders`
  (empty ones too), `directory(path)` (a folder or a directory below one: its `directories`,
  empty ones too, and its `files(first, after)`, both by name; for browsing),
  `deletedFiles(first, after)`, `drive` (the Google Drive connection: connected or not, the
  account, the last error, the last scan and what it changed).
- Mutations: `deleteFile(id)`, `restoreFile(id)` (userError `LEFT_STORAGE` as above),
  `moveFile(id, to, overwrite = false)` (as `POST /move`: userErrors `NOT_FOUND`, `CONFLICT`,
  `INVALID_PATH`, `FORBIDDEN`), `createUploadUrl(name, mediaType)` (the owner only: "Uploads"
  above),
  `createDirectory(path)` (and the ones above it; an empty folder in Drive too; existing is
  fine), `deleteDirectory(path)` (userError `FOLDER_HAS_FOREIGN_FILES` as above),
  `connectGoogleDrive(code, redirectUri, codeVerifier)` (refused, `GOOGLE_REFUSED`, when Google
  grants less than full Drive access), `disconnectGoogleDrive`, and for the owner `scanDrive`
  (the scan above, now: what it added, moved, removed, restored, skipped). Payloads with
  `userErrors` as the conventions say.
- The same access rules: through the gateways the caller is the owner; a service calling the
  subgraph directly sees its own and its granted folders.

## Events

`files.file.created`, `.updated` (replaced), `.moved`, `.deleted`, `.restored`, `.purged`, with
`data: { "id", "path" }` (for `.moved` also `"from"`).

## Temporary and cached files (every service)

- `/tmp` is a `tmpfs` for small scratch work; it is gone when the container stops.
- Larger or reused files (downloaded inputs, map tiles) go to the service's own named volume,
  `<service>-cache`, declared in its `compose.yaml`; anything there may be deleted at any time
  and is never backed up.
- What must last goes to files (bytes) or the service's database (records).
- Another writable volume is a documented exception, listed in the label
  `personal-hub.writable-volumes` on the main container: a Turnout service's `<service>-traces`
  (its kept failed runs, mounted at `/app/var/traces` on every container of the service), files'
  local stand-in data.
  `make contract-verify` checks every running container: `/tmp` in memory, writable volumes
  only the cache or the listed ones.
