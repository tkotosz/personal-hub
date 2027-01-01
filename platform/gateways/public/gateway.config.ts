// gateway-public: anyone can call it at api.<domain>/graphql, without login. In production
// only registered (persisted) operations run and introspection is off; locally
// (PUBLIC_API_OPEN=true) query text and introspection are allowed too, for writing new
// public queries. Depth, size and cost are limited; rate limiting happens at the proxy.
// A good answer to a saved query asked by GET may be kept for a minute, nothing else is.
// An error from a service is one fixed text: which service failed, and why, is nobody's business here.
//
// It is also the public MCP server, at api.<domain>/mcp, without login: its tools are the
// operations in the services' public tool files (collected by bin/compose-schema into
// var/mcp-tools/public), over the same public supergraph, so no tool can reach private data.
// Whatever the public API offers can become a tool; the contract allows no public mutation yet
// (the first one gets its own plan), and one would be offered as a writing tool.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type GatewayPlugin } from '@graphql-hive/gateway';
import { useMCP } from '@graphql-hive/plugin-mcp';
import { GraphQLError, print } from 'graphql';
// Reading tool files, keeping the usable ones.
import { annotations, toolName, toolOperations, usableTools } from './mcp-tools.ts';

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

/** Unknown ids are cheap to send: the folder is not read again more often than this. */
const READ_AGAIN_AFTER_MS = 5_000;

/**
 * Finds a registered operation by its id. An unknown id has the folder read again: a deploy starts
 * a new version of a client before this gateway, with its operations already in the folder.
 */
function persistedDocuments(root: string): (id: string) => string | null {
  let documents = loadPersistedDocuments(root);
  let readAt = Date.now();
  console.log(JSON.stringify({ level: 'info', msg: `loaded ${documents.size} persisted documents` }));
  return (id) => {
    if (!documents.has(id) && Date.now() - readAt >= READ_AGAIN_AFTER_MS) {
      readAt = Date.now();
      try {
        documents = loadPersistedDocuments(root);
        console.log(JSON.stringify({ level: 'info', msg: `loaded ${documents.size} persisted documents again` }));
      } catch (error) {
        // a file replaced in this moment: those known stay, the next try reads it
        console.log(JSON.stringify({ level: 'warn', msg: `persisted documents not read again: ${String(error)}` }));
      }
    }
    return documents.get(id) ?? null;
  };
}

/** The code of the gateway's own error about a query that costs too much (`demandControl`). */
const TOO_EXPENSIVE = 'COST_ESTIMATED_TOO_EXPENSIVE';

/**
 * Whatever goes wrong while a query runs says the same, as anyone can make a service fail on purpose: no
 * name, code or words of the service, nor a status or header it asks for. Such an error names the field
 * it is about, and the gateway writes the service's name into it. The gateway's own stay as they are: most
 * (query text, a variable that is missing) have neither, and the one about the cost, which names a field but no
 * service, is known by its code. Nothing logs that one, so only the answer can say it. Here and not in
 * `maskedErrors`, which comes before the gateway looks for errors to try again. It covers the tools at /mcp too.
 */
function hideServiceErrors(): GatewayPlugin {
  const hidden = ({ path, extensions }: GraphQLError) => extensions?.serviceName || (path && extensions?.code !== TOO_EXPENSIVE);
  return {
    onResultProcess({ result, setResult }) {
      if (!('errors' in result) || !result.errors?.length) return;
      const errors = result.errors.map((error) => (hidden(error) ? new GraphQLError('Unexpected error.', { path: error.path }) : error));
      setResult({ ...result, errors });
    },
  };
}

/**
 * Browsers may keep the answer to a saved query asked by GET for a minute, so a page opened twice
 * asks once. Only a whole answer: one with errors, and everything else, is not kept.
 */
function keepGoodAnswers(): GatewayPlugin {
  const good = new WeakSet<Request>();
  return {
    onResultProcess({ request, result }) {
      if (request.method !== 'GET' || !new URL(request.url).searchParams.has('documentId')) return;
      if ('data' in result && !result.errors?.length) good.add(request);
    },
    onResponse({ request, response }) {
      response.headers.set('cache-control', response.ok && good.has(request) ? 'public, max-age=60' : 'no-store');
    },
  };
}

const open = process.env.PUBLIC_API_OPEN === 'true';
const MCP_PATH = '/mcp';
// The services' public tool files, collected by bin/compose-schema into var/mcp-tools/public
// (var/mcp-tools is mounted as a folder: compose-schema replaces its subfolders whole).
const TOOL_FOLDERS = ['/gateway/mcp-tools/public'];
// The composed public API, written by bin/compose-schema; it restarts this gateway when it changes.
const PUBLIC_SCHEMA = '/gateway/supergraph/public.schema.graphql';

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
const savedDocument = persistedDocuments('/persisted-documents');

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
    getPersistedOperation: (id: string) => savedDocument(id.replace(/^sha256:/, '')),
    // On /mcp the MCP plugin runs the operations of its tool files (fixed at start, checked
    // against the public API); a client there speaks MCP and cannot send a query of its own.
    allowArbitraryDocuments: (request: Request) => open || new URL(request.url).pathname === MCP_PATH,
  },
  disableIntrospection: !open,
  maxDepth: 10,
  maxTokens: 1000,
  demandControl: { maxCost: 5000, listSize: 100 },
  plugins: (ctx) => {
    const tools = usableTools(toolOperations(TOOL_FOLDERS), PUBLIC_SCHEMA, ctx.log);
    ctx.log.info(`Public MCP tools: ${tools.map(toolName).join(', ') || 'none'}`);
    return [
      mcpPostOnly(),
      hideServiceErrors(),
      keepGoodAnswers(),
      useMCP(ctx, {
        name: 'personal-hub-public',
        version: '1.0.0',
        path: MCP_PATH,
        operationsStr: tools.map((operation) => print(operation)).join('\n\n') || undefined,
        // Annotations: a query reads, a mutation writes. Output schemas off: the
        // plugin describes custom scalars as objects there; results come back as JSON text.
        tools: tools.map((operation) => ({
          name: toolName(operation),
          source: { type: 'graphql' as const, operationName: operation.name!.value, operationType: operation.operation },
          tool: { annotations: annotations(operation) },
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
