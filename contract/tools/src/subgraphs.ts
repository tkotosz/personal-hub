import { readFile } from 'node:fs/promises';
import type { Labels } from './platform.ts';

export type Variant = 'admin' | 'public';

/**
 * A running service's GraphQL endpoints, from its Docker labels; `public` is absent for a
 * service without public data. `base` (for /health, /metrics and /mcp-tools/…) is the admin
 * URL's origin. `mcpTools`: the variants it serves MCP tool files for (label
 * `personal-hub.mcp-tools`, contract/mcp-tools.md). `connections`: it serves a connections.yaml
 * (label `personal-hub.connections`, contract/connections.md). `labels`: its event and
 * outside-service labels (contract/labels.md).
 */
export type Subgraph = { name: string; admin: string; public?: string; base: string; mcpTools: Variant[]; connections: boolean; labels: Labels };

export async function readSubgraphs(path: string): Promise<Subgraph[]> {
  const entries = JSON.parse(await readFile(path, 'utf8')) as {
    name: string;
    admin: string;
    public?: string;
    mcpTools?: string;
    connections?: string;
    publishes?: string;
    consumes?: string;
    external?: string;
  }[];
  return entries.map((entry) => ({
    name: entry.name,
    admin: entry.admin,
    // The labels contract-verify checks (contract/labels.md); empty ones are left out.
    labels: Object.fromEntries(
      [
        ['personal-hub.events.publishes', entry.publishes],
        ['personal-hub.events.consumes', entry.consumes],
        ['personal-hub.external', entry.external],
      ].filter((pair): pair is [string, string] => typeof pair[1] === 'string' && pair[1] !== ''),
    ),
    ...(entry.public ? { public: entry.public } : {}),
    base: new URL(entry.admin).origin,
    connections: entry.connections === 'true',
    mcpTools: (entry.mcpTools ?? '')
      .split(',')
      .map((variant) => variant.trim())
      .filter((variant): variant is Variant => variant === 'admin' || variant === 'public'),
  }));
}

/** A service's MCP tool file for one variant (`GET <base>/mcp-tools/<variant>.graphql`). */
export async function fetchToolFile(subgraph: Subgraph, variant: Variant): Promise<string> {
  const url = `${subgraph.base}/mcp-tools/${variant}.graphql`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return await response.text();
}

/** A service's connections.yaml (`GET <base>/connections.yaml`, contract/connections.md). */
export async function fetchConnectionsFile(subgraph: Subgraph): Promise<string> {
  const url = `${subgraph.base}/connections.yaml`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return await response.text();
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
