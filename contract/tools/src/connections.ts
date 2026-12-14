// The services' connections.yaml files (contract/connections.md), collected into the catalog the
// connections service reads (var/connections/catalog.json): the providers they define, what each
// service needs, and the problems found. Only the shape is checked here; connections checks each
// definition fully, and uses only the definitions the owner confirmed.
import { parse } from 'yaml';

export type ConnectionsFile = { service: string; text: string };
export type Catalog = {
  providers: Record<string, { definedBy: string[]; definition: Record<string, unknown> }>;
  needs: Record<string, Record<string, { scopes: string[] }>>;
  problems: string[];
};

const KEY = /^[a-z0-9][a-z0-9-]{0,62}$/;

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A value with its map keys sorted, so two definitions compare by their content. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (isMap(value)) return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  return value;
}

/** Problems with one service's file (its shape only); empty when it is fine. */
export function fileProblems(service: string, text: string): string[] {
  let data: unknown;
  try {
    data = parse(text);
  } catch (error) {
    return [`${service}: connections.yaml is not YAML (${error instanceof Error ? error.message.split('\n')[0] : String(error)})`];
  }
  if (!isMap(data)) return [`${service}: connections.yaml is not a map with uses and providers`];
  const problems: string[] = [];
  const uses = data.uses ?? {};
  const providers = data.providers ?? {};
  if (!isMap(uses)) problems.push(`${service}: uses is not a map of providers`);
  else {
    for (const [key, need] of Object.entries(uses)) {
      if (!KEY.test(key)) problems.push(`${service}: uses.${key}: a provider key is a-z, 0-9 and -`);
      const scopes = isMap(need) ? (need.scopes ?? []) : need === null ? [] : undefined;
      if (!Array.isArray(scopes) || !scopes.every((scope) => typeof scope === 'string' && /^\S{1,200}$/.test(scope))) {
        problems.push(`${service}: uses.${key}.scopes is not a list of scopes`);
      }
    }
  }
  if (!isMap(providers)) problems.push(`${service}: providers is not a map`);
  else {
    for (const [key, definition] of Object.entries(providers)) {
      if (!KEY.test(key)) problems.push(`${service}: providers.${key}: a provider key is a-z, 0-9 and -`);
      if (!isMap(definition) || (definition.kind !== 'oauth2' && definition.kind !== 'fields')) {
        problems.push(`${service}: providers.${key}: a definition with kind oauth2 or fields`);
      }
    }
  }
  return problems;
}

/**
 * The catalog of every service's file. A provider two services define differently is left out
 * (with a problem) until they agree; a file with problems adds nothing.
 */
export function collectCatalog(files: ConnectionsFile[]): Catalog {
  const catalog: Catalog = { providers: {}, needs: {}, problems: [] };
  const conflicting = new Set<string>();
  for (const { service, text } of [...files].sort((a, b) => a.service.localeCompare(b.service))) {
    const problems = fileProblems(service, text);
    if (problems.length > 0) {
      catalog.problems.push(...problems);
      continue;
    }
    const data = parse(text) as { uses?: Record<string, { scopes?: string[] } | null>; providers?: Record<string, Record<string, unknown>> };
    for (const [key, need] of Object.entries(data.uses ?? {})) {
      (catalog.needs[service] ??= {})[key] = { scopes: [...(need?.scopes ?? [])] };
    }
    for (const [key, definition] of Object.entries(data.providers ?? {})) {
      const known = catalog.providers[key];
      if (known === undefined) {
        if (!conflicting.has(key)) catalog.providers[key] = { definedBy: [service], definition };
      } else if (JSON.stringify(canonical(known.definition)) === JSON.stringify(canonical(definition))) {
        known.definedBy.push(service);
      } else {
        catalog.problems.push(`${key}: ${known.definedBy.join(', ')} and ${service} define it differently; it is left out until they agree`);
        conflicting.add(key);
        delete catalog.providers[key];
      }
    }
  }
  return catalog;
}
