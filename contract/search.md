# Search

The `search` platform service finds the owner's things across every service: one search box in
the admin app and one tool for Claude. Services send it **search documents** through the
`events` exchange; it keeps them in a search engine and answers queries, by the words of the query
and by its meaning. It calls no other service but the platform's embedder (`embedder.md`), and no
service calls it. The engine is the search service's own business: no
event and no field here depends on it, so it can be replaced without any other service
changing.

## Search documents

A service with something worth finding (an activity, a video, a file, a memory) publishes one
search document per thing. A document is identified by `(service, type, id)`; `service` is the
event's `source`.

| Type | When | `data` |
|---|---|---|
| `<service>.searchDocument.updated` | A thing was created, or what its document says changed (also when it comes back from soft delete) | the whole document (below) |
| `<service>.searchDocument.deleted` | A thing was deleted (soft delete included: a deleted thing is not found) | `{ type, id }` |

The search service's queue binds `*.searchDocument.updated`, `*.searchDocument.deleted` and
`*.searchReindex.completed`.

**`data` is the exception to thin payloads:** the search service cannot read the content back
(it knows no other service's API). An `updated` event carries the whole document and replaces
the earlier one; there are no partial updates.

| Field | Type | Required | Meaning |
|---|---|---|---|
| `type` | `[a-z][a-zA-Z]*`, at most 50 characters | yes | The kind of thing, the service's own word (`activity`, `video`, `file`, `memory`). Shown with the service as a filter. |
| `id` | string, at most 100 characters | yes | The thing's id in that service (usually its UUIDv7). |
| `title` | string, 1–300 characters | yes | What a result shows first. |
| `text` | string, at most 20 000 characters | no | Everything else worth finding, as plain text (description, notes, place names, other titles). Longer text is cut. |
| `link` | admin link | yes | Where a result leads: a path in the admin app (`contract/notifications.md`, "Links"). |
| `date` | DateTime | no | The date that matters for the thing (when the activity started, when the video was rendered); results can be sorted by it. |
| `language` | BCP 47 tag (`hu`, `en`) | no | The main language of the text, a hint for word matching. |
| `keywords` | list of strings, at most 50 of at most 100 characters each | no | Extra words to match on (labels, kinds, other names), not shown. |
| `described` | boolean | no | `true`: the title and text say in words what the thing is, so it is also compared by meaning ("floor lamp", a memory, a bill). Leave it out for things that only have a name (a film, a ride, a place, a file): names are near to everything in their language and push out what was asked for. |
| `about` | `{ service, id }` | no | The document stands for another service's record (a memory of an activity): `service` and `id` are that record's own document's. When a search finds both, the record is the one hit, with this document's link beside it. |

**Order:** events can arrive late or twice. The search service keeps, for each document, the
`time` of the event it last applied, and ignores an older event about the same document. A
`deleted` is kept as a tombstone for 30 days, so an older `updated` arriving afterwards does not
bring the thing back.

**What goes in:** whatever the owner would search by, and nothing that is only for machines
(tokens, file contents in bulk, raw data). The index holds copies of private text: it is on the
platform network only, never on a public schema, and never backed up.

## Reindexing

The index is derived data: it lives in the search service's cache volume (contract item 10), may
be emptied at any time, and is rebuilt by asking the services to send everything again.

1. The search service publishes `search.reindex.requested` with
   `{ reindexId, services }`: `services` is the list of service names to resend, or `null` for
   every service. It does so when the owner asks (`reindexSearch` below) and on start when its
   index is empty.
2. A service that publishes search documents binds `search.reindex.requested`. When its name is
   listed (or `services` is `null`), it publishes an `updated` event for every thing that is
   not deleted, in pages, no faster than 200 events a second, then
   `<service>.searchReindex.completed` with `{ reindexId, count }`.
3. When that arrives, the search service removes that service's documents not updated since the
   request (things deleted while no event got through).

A service that has nothing to send still answers with `count: 0`. Answering twice is harmless.

## Admin API

On gateway-admin only: search has **no public subgraph**, now or later. Conventions as in
`contract/graphql-conventions.md`.

```graphql
type Query {
  """
  The owner's things in every service, best first, by the words of the query (typos and word
  beginnings match) and by its meaning. By date, only by words.
  """
  search(
    query: String!
    "Only these services' documents."
    services: [String!]
    "Only these types (of any service)."
    types: [String!]
    "RELEVANCE (default) or DATE (newest first)."
    order: SearchOrder
    first: Int
    after: String
  ): SearchHitConnection!
  searchStatus: SearchStatus!
}

type Mutation {
  "Asks every service (or the listed ones) to send its documents again."
  reindexSearch(services: [String!]): ReindexSearchPayload!
}

enum SearchOrder { RELEVANCE DATE }

type SearchHitConnection {
  nodes: [SearchHit!]!
  pageInfo: PageInfo!
  "May be an estimate past 1000."
  totalCount: Int!
  "True: the meaning of the query could not be looked for just now, only its words."
  meaningSkipped: Boolean!
}

enum SearchFoundBy {
  "The words of the query are in it."
  WORDS
  "It is among the nearest in meaning, which may still be far."
  MEANING
}

type SearchHit {
  service: String!
  type: String!
  documentId: String!
  title: String!
  "The title in parts, the matching ones marked."
  titleParts: [TextPart!]!
  """
  A short piece of the text around the matches, in parts; empty when only the title matched, the
  beginning of the text when only the meaning did.
  """
  snippet: [TextPart!]!
  link: String!
  date: DateTime
  foundBy: [SearchFoundBy!]!
  "The memory about this thing, when the search found that too: it has no hit of its own then."
  memoryLink: String
}

"A piece of text; match is true for the words that matched the query."
type TextPart {
  text: String!
  match: Boolean!
}

type SearchStatus {
  documentCount: Int!
  services: [SearchServiceStatus!]!
  "The last reindex asked for, if any."
  lastReindex: SearchReindex
}

type SearchServiceStatus {
  service: String!
  documentCount: Int!
  lastUpdatedAt: DateTime
}

type SearchReindex {
  reindexId: ID!
  requestedAt: DateTime!
  services: [String!]
  "Services that have answered with searchReindex.completed."
  completed: [String!]!
}

type ReindexSearchPayload {
  reindex: SearchReindex
  userErrors: [UserError!]!
}
```

- **Highlights are parts, not markup:** a client renders `TextPart`s (bold where `match`), so
  no HTML or marker characters travel through the API and nothing in a document can inject
  markup.
- **Words and meaning:** the two lists of hits are joined by rank; a thing called exactly what was
  asked for comes first. There are always nearest things in meaning, near or not: a client says so
  where `foundBy` is only `MEANING`. When the embedder does not answer, search goes on by words.
- `first` is at most 50 (default 20). Cursors are opaque.
- An empty or whitespace-only `query` gives no hits (not "everything").
- A hit has no `id` of its own: `(service, type, documentId)` names the thing, `link` opens it.

**Tool for Claude** (`mcp-tools/admin.graphql`): `search_find` (the `search` query: words,
optional services and types; it returns titles, snippets as plain text, and links as admin
links, which Claude can turn into `{ADMIN_URL}<link>` for the owner).

## Events the search service publishes

| Type | When | `data` |
|---|---|---|
| `search.reindex.requested` | A reindex was asked for (by the owner or because the index was empty) | `{ reindexId, services }` |
