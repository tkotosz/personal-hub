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
  requests through the file route after checking the login token; gateway-admin and
  gateway-mcp put it on their requests to the subgraphs of the platform's services (files,
  shares).

A token is `<caller>.<signature>`, where `<caller>` is a service name (`[a-z][a-z0-9_]*`, the
name given to `bin/add-service`) or `owner`, and `<signature>` is the base64url encoding (no padding) of
`HMAC-SHA256(key = SERVICE_TOKEN_SECRET, message = "personal-hub:" + <caller>)`. A platform
service checks a token by computing the same signature (in constant time): nothing is stored,
and a new `SERVICE_TOKEN_SECRET` replaces every token. Only the platform (`.env`) and the
services that check tokens (files, shares) know the secret: `bin/add-service <name> <env file>
--checks-tokens` writes it into such a service's env file as `SERVICE_TOKEN_SECRET`.

No token, a malformed one or a wrong signature: 401. A valid caller without access: 403.
Not checked: `/health`, `/metrics`, and the subgraph's `{ _service { sdl } }` (the schema is not
data; `bin/compose-schema` reads it without a token).

## Paths and folders

- A path is `<folder>/<rest>`: UTF-8, segments separated by `/`, no empty segment, no `.` or
  `..`, no leading or trailing `/`, at most 1024 bytes. The folder is the first segment.
- In Google Drive a path is `personal-hub/<path>`; on the local disk, `<root>/<path>`.
- A file has a path (unique among the files not deleted) and an id (UUIDv7) that stays the same
  when it is moved or replaced.
- Directories exist when created (`PUT /directories/…`) or when a file is in them.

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

## HTTP API (the bytes)

On the platform network only, port 8080. Responses with a body are JSON unless they are the
file itself. A file's JSON:

```json
{ "id": "01a2…", "path": "wornways/videos/2026-11.mp4", "size": 3165708,
  "mediaType": "video/mp4", "sha256": "…", "createdAt": "…", "updatedAt": "…" }
```

| Request | Does | Answers |
|---|---|---|
| `PUT /files/<path>` | Creates or replaces the file with the request body (streamed). `Content-Type` is the media type (`application/octet-stream` if missing). `If-None-Match: *` refuses to replace. | 201 created / 200 replaced, the file's JSON; 409 if the path is a directory; 412 with `If-None-Match: *` and an existing file; 413 over the size limit (`FILES_MAX_SIZE`, default 5 GB) |
| `GET /files/<path>` | The bytes, streamed; `Range` (one range) gives 206. Headers: `Content-Type`, `Content-Length`, `Last-Modified`, `ETag` (`"<sha256>"`), `X-File-Id`, `X-File-Path` (the path, each segment percent-encoded as UTF-8, so any name fits a header), `Accept-Ranges: bytes`. | 200 / 206 / 404 / 416 |
| `HEAD /files/<path>` | The same headers, no body. | 200 / 404 |
| `DELETE /files/<path>` | Soft delete (restorable for 30 days, then purged). | 204 / 404 |
| `GET /ids/<id>`, `HEAD /ids/<id>` | As `/files/<path>`, by id. | as above |
| `GET /list/<directory>?deep=true&after=<cursor>&limit=<n>` | The directory's entries, `deep` for every level below; `limit` default and maximum 1000. `<directory>` may be a folder (`activities`). | 200 `{ "items": [ { "type": "file", …the file's JSON } , { "type": "directory", "path": "…" } ], "next": "<cursor or null>" }`; 404 |
| `POST /move` `{ "from": "<path>", "to": "<path>", "overwrite": false }` | Moves a file (keeps its id); needs write access to both. With `"overwrite": true` a file at `to` is soft-deleted first (restorable like any deleted file). Onto itself: nothing happens. | 200 the file's JSON / 404 / 409 if `to` exists (without `overwrite`) or is a directory |
| `POST /copy` `{ "from": "<path>", "to": "<path>", "overwrite": false }` | Copies a file (a new id); read access to `from`, write to `to`. `overwrite` as for move. | 200 / 404 / 409 |
| `PUT /directories/<path>` | Creates a directory (and its parents). | 201 / 200 if it exists |
| `HEAD /directories/<path>` | Whether a directory exists. | 200 / 404 |
| `DELETE /directories/<path>` | Soft-deletes the directory and everything in it; in Google Drive its folder goes to the trash. Refused, with nothing deleted, when the folder holds files the owner added in Drive by hand (the hub may not touch those, and Drive will not trash a folder holding them). | 204 / 404 / 409 `folder_has_foreign_files` |

Errors: `{ "error": "<code>", "message": "…" }` with codes `invalid_path`, `unauthenticated`,
`forbidden`, `not_found`, `conflict`, `folder_has_foreign_files`, `precondition_failed`,
`too_large`, `range`.

Files the owner puts into the hub's folders by hand (in the Drive app) are invisible to the hub
(scope `drive.file`, checked 2026-12-13; also with `drive.item` added, for files dropped into a
folder the app created); "Add from Drive" in the admin app (Google's file picker) is how such
files join the hub. The connection asks for `drive.file` and `drive.item`: whether picking a
folder (the hub's root) grants its contents, files added later included, is being tried out.

### The file route (the owner, from the browser)

The admin app uses the same requests on its own address: `admin.<domain>/files/…` and
`/ids/…`. The files service declares the route with labels on its main container; the proxy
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

Only routes behind `login-check@docker` may be added on the admin address, and only by the
platform's own services (files). No token: 401; another account: 403.

## GraphQL (the list)

An admin subgraph (`personal-hub.subgraph=files`), for the admin app, Claude and other
services:

- `File` is an entity (`@key(fields: "id")`): `id`, `path`, `folder`, `name`, `size`,
  `mediaType`, `sha256`, `createdAt`, `updatedAt`, `deletedAt`. Another service's type points
  to a file with `file: File` (a federation reference) and the gateways fill in the rest.
- Queries: `files(folder, prefix, first, after)`, `file(id)`, `fileByPath(path)`, `folders`,
  `deletedFiles(first, after)`, `drive` (the Google Drive connection: connected or not, the
  account, the last error).
- Mutations: `deleteFile(id)`, `restoreFile(id)`, `deleteDirectory(path)` (userError
  `FOLDER_HAS_FOREIGN_FILES` as above), `connectGoogleDrive(code, redirectUri, codeVerifier)`,
  `disconnectGoogleDrive`, and for the owner `addFromDrive(driveFileIds, directory)`: records
  what was picked with Google's file picker: a file under its Drive name (moved into the hub's
  folder in Drive where Drive allows, otherwise left where it is), a folder's files under
  `<directory>/<folder name>/` (left in place), and for the hub's own root folder: the Drive
  counts as granted (`drive { rootGranted }`) and is scanned; Google Docs files have no bytes and
  are refused. `scanDrive` registers the files in the hub's Drive folders the hub does not know
  yet, as far as Drive lets it see them. Payloads with `userErrors` as the conventions say.
- `drivePicker` (owner only): a short-lived access token (scope `drive.file`) for Google's file
  picker in the admin app; null unless the files are in a connected Google Drive.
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
