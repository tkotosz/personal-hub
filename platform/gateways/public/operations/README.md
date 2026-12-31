The registered public operations, one `.graphql` file each (docs/architecture.md, section 6). This file
keeps the folder, which gateway-public mounts.

- `site-<name>.graphql`: the saved queries of the site, brought here from its image by `bin/site-queries
  <version>` in the pull request that changes its version. `site-<name>.before.graphql`: those the version
  before had, for the browser tabs still open with it. Never edited by hand: a query's id is the sha256
  of its bytes.
- Any other name: an operation written here.
