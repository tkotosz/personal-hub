# Embedder

The platform's embedder turns texts into vectors of their meaning: texts that mean about the same
get vectors that point about the same way, also in different languages. The brain compares memories
with it, the search service documents. It runs a model on the hub's own server; no text leaves it.

It is one container (`brain-embedder` in `services/brain.yaml`), run from the brain's image, which holds the
model; it keeps nothing and publishes no route, so only containers on the platform network reach it. A service that uses it
gets its address in `EMBEDDER_URL` and must go on without it: it can be down, and a hub without the
brain has none.

## Asking

`POST /embed`, JSON:

| Field | Type | Meaning |
|---|---|---|
| `role` | `question` or `passage` | What someone searches for, or a text kept to be found. The model embeds the two differently: a question is compared with passages. |
| `texts` | list of strings | At most a few dozen. The model reads the first 512 tokens of each, about 1,500 characters: longer texts are sent in parts. |

The answer:

| Field | Type | Meaning |
|---|---|---|
| `model` | string | The version of the model, its tokenizer and its settings. Vectors are only comparable when this is equal: keep it with each vector, and make them anew when it changes. |
| `vectors` | list of lists of numbers | One for each text, in order, 768 numbers of unit length. |

Anything but a 200 with a vector for each text counts as no answer.

- **Questions go first:** a question waits at most for the one text being embedded. Someone waits
  for it, so give it a short time limit (a second or two) and go on without it.
- **Passages** are for background work, a few at a time, with a long time limit (half a minute); after
  no answer, try again a minute later, not at once.
- **Distances say which is nearest, not whether it is near:** unrelated texts are often as close as right
  answers. Show the nearest few as such, or join them with a search by words.

`GET /health` answers 200 when it is ready.
