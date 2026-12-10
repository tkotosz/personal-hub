// gateway-public: anyone can call it at api.<domain>/graphql, without login. In production
// only registered (persisted) operations run and introspection is off; locally
// (PUBLIC_API_OPEN=true) query text and introspection are allowed too, for writing new
// public queries. Depth, size and cost are limited; rate limiting happens at the proxy.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from '@graphql-hive/gateway';

/**
 * Registered operations: every .graphql file under /persisted-documents (mounted read-only
 * from platform/gateways/public/operations). A document's id is the sha256 hex of the file's
 * bytes; clients send it as `documentId`.
 */
function loadPersistedDocuments(root: string): Map<string, string> {
  const documents = new Map<string, string>();
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.graphql')) continue;
    const text = readFileSync(join(entry.parentPath, entry.name), 'utf8');
    documents.set(createHash('sha256').update(text).digest('hex'), text);
  }
  return documents;
}

const open = process.env.PUBLIC_API_OPEN === 'true';
const documents = loadPersistedDocuments('/persisted-documents');
console.log(JSON.stringify({ level: 'info', msg: `loaded ${documents.size} persisted documents` }));

export const gatewayConfig = defineConfig({
  // Composed from the running services by bin/compose-schema into var/supergraph/ (mounted
  // as a folder, so a replaced file is seen); re-read every few seconds. Until a service has
  // been composed, a placeholder schema with no services.
  supergraph: () =>
    readFileSync(existsSync('/gateway/supergraph/public.graphql') ? '/gateway/supergraph/public.graphql' : '/gateway/no-services.graphql', 'utf8'),
  pollingInterval: 10_000,
  graphqlEndpoint: '/graphql',
  landingPage: false,
  graphiql: false,
  persistedDocuments: {
    getPersistedOperation: (id: string) => documents.get(id.replace(/^sha256:/, '')) ?? null,
    allowArbitraryDocuments: open,
  },
  disableIntrospection: !open,
  maxDepth: 10,
  maxTokens: 1000,
  demandControl: { maxCost: 5000, listSize: 100 },
  propagateHeaders: {
    fromClientToSubgraphs: ({ request }) => ({ 'x-correlation-id': request.headers.get('x-correlation-id') }),
  },
  prometheus: {
    // Its outgoing-fetch metric throws on supergraph loading (a request without a method);
    // subgraph timings are still in graphql_gateway_subgraph_execute_duration.
    metrics: { graphql_gateway_fetch_duration: false },
  },
});
