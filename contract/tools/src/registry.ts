// The schema registry (the `schemas` platform service, docs/architecture.md section 6): every
// composition is checked there before anything is written, and published when the check allows
// it; a service's new subgraph is checked there before it is deployed. Its HTTP API is on the
// platform's network, for the owner's token only.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Variant } from './subgraphs.ts';

export type Subgraph = { service: string; sdl: string };
/** A variant's composed API: its API schema and every service's subgraph; null when no service offers it. */
export type CandidateApi = { apiSchema: string; subgraphs: Subgraph[] } | null;
/** A document a client is known to send: a service's MCP tool file or a registered operation. */
export type KnownOperation = { variant: Variant; source: string; document: string };

export type CheckRequest = {
  kind: 'compose' | 'deploy';
  service: string | null;
  publish: boolean;
  acceptBreaking: boolean;
  variants: Record<Variant, CandidateApi>;
  operations: KnownOperation[];
};

export type Change = { variant: Variant; level: 'breaking' | 'dangerous' | 'safe'; kind: string; message: string };
export type BrokenOperation = { variant: Variant; source: string; name: string | null; message: string };
export type CheckAnswer = {
  id: string;
  outcome: 'passed' | 'refused' | 'accepted';
  published: { variant: Variant; id: string; number: number }[];
  changedServices: string[];
  changes: Change[];
  brokenOperations: BrokenOperation[];
};
export type LiveApis = Record<Variant, { id: string; number: number; subgraphs: Subgraph[] } | null>;

/** What a breaking candidate gets when nothing on the command line says: `refuse` or `accept`. */
export type Policy = 'refuse' | 'accept';

/** The policy from SCHEMA_BREAKING_CHANGES (compose.yaml: accept; compose.production.yaml: refuse); refuse when unset. */
export function policyOf(value: string | undefined): Policy {
  if (value === undefined || value === '' || value === 'refuse') return 'refuse';
  if (value === 'accept') return 'accept';
  throw new Error(`SCHEMA_BREAKING_CHANGES is "refuse" or "accept", not "${value}"`);
}

/** The registry's HTTP API, as the owner. */
export class Registry {
  private readonly url: string;
  private readonly ownerToken: string;

  constructor(url: string, ownerToken: string) {
    this.url = url;
    this.ownerToken = ownerToken;
  }

  async check(request: CheckRequest): Promise<CheckAnswer> {
    return (await this.call('/checks', { method: 'POST', body: JSON.stringify(request) })) as CheckAnswer;
  }

  async live(): Promise<LiveApis> {
    return (await this.call('/live', { method: 'GET' })) as LiveApis;
  }

  private async call(path: string, init: { method: string; body?: string }): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(`${this.url}${path}`, {
        ...init,
        headers: { authorization: `Bearer ${this.ownerToken}`, 'content-type': 'application/json' },
      });
    } catch (error) {
      throw new RegistryUnavailable(`${this.url}${path}: ${error instanceof Error ? (error.cause instanceof Error ? error.cause.message : error.message) : String(error)}`);
    }
    const body = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
    if (response.status >= 500) throw new RegistryUnavailable(`${this.url}${path}: HTTP ${response.status}`);
    if (!response.ok) throw new Error(`The schema registry refused the request (HTTP ${response.status}): ${body.message ?? body.error ?? ''}`);
    return body;
  }
}

/** The live subgraphs with those of the services that change taken out and their new ones put in. */
export function replaced(live: Subgraph[], services: string[], changed: Subgraph[]): Subgraph[] {
  return [...live.filter((subgraph) => !services.includes(subgraph.service)), ...changed];
}

/** The registry did not answer, or is down. */
export class RegistryUnavailable extends Error {}

/**
 * The known operations in a folder of `.graphql` files (one variant), each named by `<prefix>/<file>`;
 * a missing folder has none.
 */
export async function operationsIn(folder: string, variant: Variant, prefix: string): Promise<KnownOperation[]> {
  const files = await readdir(folder).catch(() => [] as string[]);
  return Promise.all(
    files
      .filter((file) => file.endsWith('.graphql'))
      .sort()
      .map(async (file) => ({ variant, source: `${prefix}/${file}`, document: await readFile(join(folder, file), 'utf8') })),
  );
}

/** Uses the same manifest as the gateway. An explicitly configured artifact must exist. */
export async function adminMcpOperationsIn(path: string, required: boolean): Promise<KnownOperation[]> {
  const contents = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (!required && error.code === 'ENOENT') return null;
    throw error;
  });
  if (contents === null) return [];
  const manifest = JSON.parse(contents);
  if (manifest?.version !== 1 || typeof manifest.operations !== 'object'
    || manifest.operations === null || Array.isArray(manifest.operations)) {
    throw new Error('Invalid Admin MCP operation manifest');
  }
  return Object.entries(manifest.operations).sort(([a], [b]) => a.localeCompare(b)).map(([id, document]) => {
    if (typeof document !== 'string' || id !== `sha256:${createHash('sha256').update(document).digest('hex')}`) {
      throw new Error('Admin MCP operation ID does not match its document');
    }
    return { variant: 'admin', source: `admin-mcp/${id}`, document };
  });
}

/** The check in words, one line each, for the person running the composition or the deploy. */
export function report(answer: CheckAnswer, kind: CheckRequest['kind']): string[] {
  const published = answer.published.map((v) => `${v.variant} version ${v.number}`).join(', ');
  const changed = answer.changedServices.length > 0 ? ` (changed: ${answer.changedServices.join(', ')})` : '';
  const head =
    answer.outcome === 'refused'
      ? `schemas: REFUSED, check ${answer.id}${changed}`
      : `schemas: ${answer.outcome}, check ${answer.id}${changed}; ${published === '' ? (kind === 'deploy' ? 'nothing published (a check before a deploy)' : 'nothing changed, nothing published') : `published ${published}`}`;
  const lines = [head];
  for (const change of answer.changes) lines.push(`  ${change.level.padEnd(9)} ${change.variant.padEnd(6)} ${change.message}`);
  for (const broken of answer.brokenOperations) {
    lines.push(`  ${'broken'.padEnd(9)} ${broken.variant.padEnd(6)} ${broken.source}${broken.name === null ? '' : ` ${broken.name}`}: ${broken.message}`);
  }
  return lines;
}
