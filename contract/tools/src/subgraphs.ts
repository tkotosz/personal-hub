import { readFile } from 'node:fs/promises';

export type Variant = 'admin' | 'public';

/**
 * A running service's GraphQL endpoints, from its Docker labels; `public` is absent for a
 * service without public data. `base` (for /health and /metrics) is the admin URL's origin.
 */
export type Subgraph = { name: string; admin: string; public?: string; base: string };

export async function readSubgraphs(path: string): Promise<Subgraph[]> {
  const entries = JSON.parse(await readFile(path, 'utf8')) as { name: string; admin: string; public?: string }[];
  return entries.map((entry) => ({
    name: entry.name,
    admin: entry.admin,
    ...(entry.public ? { public: entry.public } : {}),
    base: new URL(entry.admin).origin,
  }));
}

/** Fetches a subgraph's SDL with the federation `_service` query. */
export async function fetchSdl(url: string): Promise<string> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: '{ _service { sdl } }' }),
  });
  const body = (await response.json()) as { data?: { _service?: { sdl?: string } }; errors?: unknown };
  const sdl = body.data?._service?.sdl;
  if (!response.ok || typeof sdl !== 'string') {
    throw new Error(`${url}: no SDL (HTTP ${response.status}) ${JSON.stringify(body.errors ?? '')}`);
  }
  return sdl;
}
