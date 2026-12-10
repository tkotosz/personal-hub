import { readFile } from 'node:fs/promises';

export type Variant = 'admin' | 'public';

/** A service's endpoints; `public` is absent for a service with no public subgraph. */
export type Subgraph = { name: string; admin: string; public?: string; base: string };

export async function readSubgraphs(path: string): Promise<Subgraph[]> {
  const file = JSON.parse(await readFile(path, 'utf8')) as { subgraphs: Subgraph[] };
  return file.subgraphs;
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
