# A service's image

What the hub needs from a service's image to install it. The service's repository builds and publishes
the image and knows nothing else about the hub: which version runs, with which settings, containers and
secrets, is decided in personal-hub (`versions.env`, `services/<name>.yaml`, `bin/services`).

1. **Name and version:** `tkotosz/personal-hub-<name>:X.Y.Z` on Docker Hub, published by the release
   `vX.Y.Z` in `tkotosz/personal-hub-<name>`. A published version is never overwritten. The image is the
   production build (`linux/amd64`).
2. **Its API as files,** for a service with a GraphQL API: `/app/schema/admin.graphql`, and
   `/app/schema/public.graphql`, `/app/mcp-tools/admin.graphql` and `/app/mcp-tools/public.graphql` when it
   has them. They are what the running service serves. A deploy reads them out of the image, before
   anything starts, and has the schema registry check them (`bin/check-deploy`).
   A client of the public API (the site) has its saved queries there as well, as
   `/app/operations/<name>.graphql`, the exact bytes it makes their ids from (`bin/site-queries`).
3. **HTTP on port 8080,** with `GET /health` and `GET /metrics`, and a health check of its own in the
   image. How often it is checked is the hub's choice.
4. **Settings from environment variables only.** The repository's README lists them, and the commands the
   image accepts: the migrations, the workers.
5. **Nothing to write to** except `/tmp` and the volumes the README names.

**A release that needs something new here** (a setting, a container, an event label) says so in its release
notes. The pull request that changes its version in personal-hub makes that change too.
