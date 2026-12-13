// gateway-public: anyone can call it at api.<domain>/graphql, without login. In production
// only registered (persisted) operations run and introspection is off; locally
// (PUBLIC_API_OPEN=true) query text and introspection are allowed too, for writing new
// public queries. Depth, size and cost are limited; rate limiting happens at the proxy.
//
// It is also the public MCP server, at api.<domain>/mcp, without login: its tools are the
// operations in the public tool files (platform/gateways/public/mcp-tools), queries only, over
// the same public supergraph, so no tool can reach private data.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type GatewayPlugin } from '@graphql-hive/gateway';
import { useMCP } from '@graphql-hive/plugin-mcp';
import { print, type OperationDefinitionNode } from 'graphql';
// Shared with gateway-mcp: reading tool files, keeping the usable ones.
import { toolName, toolOperations, usableTools } from './mcp-tools.ts';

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
const MCP_PATH = '/mcp';
// The public tool files and, locally, the end-to-end check's.
const TOOL_FOLDERS = ['/gateway/mcp-tools', '/gateway/test-mcp-tools'];
// The composed public API, written by bin/compose-schema; it restarts this gateway when it changes.
const PUBLIC_SCHEMA = '/gateway/supergraph/public.schema.graphql';

/** Public tools only read: a mutation or subscription in a public tool file is left out. */
function queriesOnly(operations: OperationDefinitionNode[], log: { info: (message: string) => void }): OperationDefinitionNode[] {
  return operations.filter((operation) => {
    if (operation.operation !== 'query') log.info(`Tool ${toolName(operation)} left out: public tools are queries only`);
    return operation.operation === 'query';
  });
}

/** This server offers no event stream: anything but POST on /mcp gets 405. */
function mcpPostOnly(): GatewayPlugin {
  return {
    onRequest({ url, request, endResponse, fetchAPI }) {
      if (url.pathname === MCP_PATH && request.method !== 'POST') {
        endResponse(new fetchAPI.Response(null, { status: 405, headers: { allow: 'POST' } }));
      }
    },
  };
}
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
    // On /mcp the MCP plugin runs the operations of its tool files (fixed at start, checked
    // against the public API); a client there speaks MCP and cannot send a query of its own.
    allowArbitraryDocuments: (request: Request) => open || new URL(request.url).pathname === MCP_PATH,
  },
  disableIntrospection: !open,
  maxDepth: 10,
  maxTokens: 1000,
  demandControl: { maxCost: 5000, listSize: 100 },
  plugins: (ctx) => {
    const tools = queriesOnly(usableTools(toolOperations(TOOL_FOLDERS), PUBLIC_SCHEMA, ctx.log), ctx.log);
    ctx.log.info(`Public MCP tools: ${tools.map(toolName).join(', ') || 'none'}`);
    return [
      mcpPostOnly(),
      useMCP(ctx, {
        name: 'personal-hub-public',
        version: '1.0.0',
        path: MCP_PATH,
        operationsStr: tools.map((operation) => print(operation)).join('\n\n') || undefined,
        // Every public tool only reads public data. Output schemas off, as in gateway-mcp: the
        // plugin describes custom scalars as objects there; results come back as JSON text.
        tools: tools.map((operation) => ({
          name: toolName(operation),
          source: { type: 'graphql' as const, operationName: operation.name!.value, operationType: operation.operation },
          tool: { annotations: { readOnlyHint: true, openWorldHint: false } },
          output: { schema: false as const },
        })),
      }),
    ];
  },
  propagateHeaders: {
    fromClientToSubgraphs: ({ request }) => ({ 'x-correlation-id': request.headers.get('x-correlation-id') }),
  },
  prometheus: {
    // Its outgoing-fetch metric throws on supergraph loading (a request without a method);
    // subgraph timings are still in graphql_gateway_subgraph_execute_duration.
    metrics: { graphql_gateway_fetch_duration: false },
  },
});
