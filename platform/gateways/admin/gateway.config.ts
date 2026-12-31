// gateway-admin: the apps' door to private data (the agents' is Admin MCP, through the private entry
// below). Every request needs
// a valid identity-provider token for the one allowed, verified email address, issued to one
// of the listed apps.
// Services behind it have no login code: they are on the internal network only.
import {
  createGatewayRuntime,
  createRemoteJwksSigningKeyProvider,
  defineConfig,
  extractFromHeader,
  type GatewayPlugin,
} from '@graphql-hive/gateway';
import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { GraphQLError, Kind, parse } from 'graphql';

function env(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
}

/** Refuses any token whose email is not the allowed, verified address. */
function allowedEmailOnly(allowedEmail: string): GatewayPlugin {
  return {
    onExecute({ args, setResultAndStopExecution }) {
      const claims = (args.contextValue as { jwt?: { payload?: Record<string, unknown> } }).jwt?.payload;
      const email = typeof claims?.email === 'string' ? claims.email.toLowerCase() : null;
      if (claims?.email_verified !== true || email !== allowedEmail.toLowerCase()) {
        setResultAndStopExecution({
          errors: [new GraphQLError('Forbidden', { extensions: { code: 'FORBIDDEN', http: { status: 403 } } })],
        });
      }
    },
  };
}

const adminApi = {
  // Composed from the running services by bin/compose-schema into var/supergraph/ (mounted
  // as a folder, so a replaced file is seen); re-read every few seconds. Until a service has
  // been composed, a placeholder schema with no services.
  supergraph: () =>
    readFileSync(existsSync('/gateway/supergraph/admin.graphql') ? '/gateway/supergraph/admin.graphql' : '/gateway/no-services.graphql', 'utf8'),
  pollingInterval: 10_000,
  landingPage: false,
  graphiql: false,
};

/** The agents that work through Admin MCP, as contract/graphql-conventions.md names them. */
const AGENTS: ReadonlySet<string> = new Set(['claude', 'chatgpt', 'gemini', 'muse']);

/**
 * What every subgraph request carries: the correlation id, the owner's token (the login was
 * checked at the door; the platform's services that check callers, files and shares, see the
 * owner by it, contract/files.md) and which client is calling
 * (contract/graphql-conventions.md, "Who is calling").
 */
function ownerHeaders(request: Request, client: string | null) {
  return {
    'x-correlation-id': request.headers.get('x-correlation-id'),
    authorization: `Bearer ${env('OWNER_TOKEN')}`,
    'x-hub-client': client,
  };
}

const MCP_GRAPHQL_PATH = '/internal/admin-mcp/graphql';
const MAX_MCP_BODY_BYTES = 64 * 1024;
const AUTH_OVERRIDE_HEADERS = ['proxy-authorization', 'x-forwarded-authorization', 'x-owner-token', 'x-service-token'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function loadManifest(path: string): Map<string, { query: string; operationName: string }> {
  const manifest: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isRecord(manifest) || manifest.version !== 1 || !isRecord(manifest.operations)) {
    throw new Error('Invalid Admin MCP operation manifest');
  }
  const operations = new Map<string, { query: string; operationName: string }>();
  for (const [id, query] of Object.entries(manifest.operations)) {
    if (typeof query !== 'string' || id !== `sha256:${createHash('sha256').update(query).digest('hex')}`) {
      throw new Error('Admin MCP operation ID does not match its document');
    }
    const definitions = parse(query).definitions;
    const operationsInDocument = definitions.filter((definition) => definition.kind === Kind.OPERATION_DEFINITION);
    const [operation] = operationsInDocument;
    if (operationsInDocument.length !== 1 || !operation?.name || operation.operation === 'subscription'
      || definitions.some((definition) => definition.kind !== Kind.OPERATION_DEFINITION && definition.kind !== Kind.FRAGMENT_DEFINITION)) {
      throw new Error('An Admin MCP document must contain one named query or mutation');
    }
    operations.set(id, { query, operationName: operation.name.value });
  }
  return operations;
}

/**
 * The manifest as bin/compose-schema last wrote it: read again when the file changes, so a new
 * manifest needs no restart; none yet (a fresh setup, before the first composition) is no
 * operations, so gateway-admin starts without it.
 */
function manifestReader(path: string): () => Map<string, { query: string; operationName: string }> {
  let cached: { modified: number; documents: Map<string, { query: string; operationName: string }> } | undefined;
  return () => {
    let modified: number;
    try {
      modified = statSync(path).mtimeMs;
    } catch {
      return new Map();
    }
    if (cached?.modified !== modified) cached = { modified, documents: loadManifest(path) };
    return cached.documents;
  };
}

async function readMcpBody(request: Request): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) throw new Error('Missing body');
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0;
    let body = '';
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      bytes += chunk.value.byteLength;
      if (bytes > MAX_MCP_BODY_BYTES) throw new RangeError('Body too large');
      body += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(body + decoder.decode());
  } finally {
    reader.releaseLock();
  }
}

function adminMcpEntry(): GatewayPlugin[] {
  const manifestPath = process.env.ADMIN_MCP_MANIFEST_PATH;
  const serviceSecrets = process.env.ADMIN_MCP_SERVICE_SECRETS;
  if (manifestPath === undefined && serviceSecrets === undefined) return [];
  const secrets = env('ADMIN_MCP_SERVICE_SECRETS').split(',');
  if (secrets.some((secret) => !/^[A-Za-z0-9._~+/-]{32,}$/.test(secret))) {
    throw new Error('Invalid Admin MCP service credential configuration');
  }
  // Compare fixed-length digests and allow a second credential during rotation.
  const credentials = secrets.map((secret) => createHash('sha256').update(secret).digest());
  const documents = manifestReader(env('ADMIN_MCP_MANIFEST_PATH'));
  // A separate in-process runtime has no Dex bypass on the browser runtime. This runtime
  // receives only requests reconstructed after the private entry's checks.
  const internal = createGatewayRuntime({
    ...adminApi,
    graphqlEndpoint: '/graphql',
    disableIntrospection: true,
    propagateHeaders: {
      fromClientToSubgraphs: ({ request }) => ({
        // the agent Admin MCP named, checked by the private entry
        ...ownerHeaders(request, request.headers.get('x-hub-client')),
        // The tool call's trace, so all its requests and the events they cause are one chain.
        // This runtime has no tracing of its own that would pass it on.
        traceparent: request.headers.get('traceparent'),
      }),
    },
  });
  return [{
    async onRequest({ url, request, endResponse, fetchAPI }) {
      if (url.pathname !== MCP_GRAPHQL_PATH) return;
      function reject(status: number, message: string, headers: Record<string, string> = {}) {
        endResponse(new fetchAPI.Response(JSON.stringify({ errors: [{ message }] }), {
          status,
          headers: { ...headers, 'content-type': 'application/json', 'cache-control': 'no-store' },
        }));
      }

      const token = /^Bearer ([A-Za-z0-9._~+/-]+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
      if (token === undefined) return reject(401, 'Unauthorized', { 'www-authenticate': 'Bearer' });
      const digest = createHash('sha256').update(token).digest();
      if (!credentials.some((credential) => timingSafeEqual(credential, digest))) {
        return reject(401, 'Unauthorized', { 'www-authenticate': 'Bearer' });
      }

      if (request.method !== 'POST') return reject(405, 'Method not allowed', { allow: 'POST' });
      if (url.search !== '' || AUTH_OVERRIDE_HEADERS.some((header) => request.headers.has(header))) {
        return reject(400, 'Invalid operation request');
      }
      // Which agent is calling: Admin MCP knows it from the login. Only an agent can come through here.
      const agent = request.headers.get('x-hub-client');
      if (agent === null || !AGENTS.has(agent)) return reject(400, 'Unknown agent');
      if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
        return reject(415, 'Expected application/json');
      }
      if (Number(request.headers.get('content-length')) > MAX_MCP_BODY_BYTES) return reject(413, 'Request too large');
      let payload: unknown;
      try {
        payload = await readMcpBody(request);
      } catch (error) {
        return error instanceof RangeError ? reject(413, 'Request too large') : reject(400, 'Invalid JSON body');
      }
      if (!isRecord(payload) || typeof payload.id !== 'string'
        || Object.keys(payload).some((key) => key !== 'id' && key !== 'variables')
        || (payload.variables !== undefined && !isRecord(payload.variables))) {
        return reject(400, 'Invalid operation request');
      }
      const operation = documents().get(payload.id);
      if (operation === undefined) return reject(404, 'Unknown operation');

      const headers = new fetchAPI.Headers({ 'content-type': 'application/json', accept: 'application/json', 'x-hub-client': agent });
      for (const name of ['x-correlation-id', 'traceparent']) {
        const value = request.headers.get(name);
        if (value !== null) headers.set(name, value);
      }
      const response = await internal.fetch('http://admin-mcp-internal/graphql', {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...operation, variables: payload.variables }),
        signal: request.signal,
      });
      response.headers.set('cache-control', 'no-store');
      endResponse(response);
    },
    onDispose: () => internal[Symbol.asyncDispose](),
  }];
}

export const gatewayConfig = defineConfig({
  ...adminApi,
  graphqlEndpoint: '/graphql',
  jwt: {
    signingKeyProviders: [createRemoteJwksSigningKeyProvider({ jwksUri: env('IDENTITY_JWKS_URL') })],
    tokenLookupLocations: [extractFromHeader({ name: 'authorization', prefix: 'Bearer' })],
    tokenVerification: {
      issuer: env('IDENTITY_ISSUER'),
      // The apps that may call this gateway: each is a client in the identity provider.
      audience: env('ALLOWED_APPS').split(','),
      algorithms: ['RS256'],
    },
    reject: { missingToken: true, invalidToken: true },
  },
  plugins: () => [allowedEmailOnly(env('ADMIN_EMAIL')), ...adminMcpEntry()],
  // Fixed at this door, never taken from the request.
  propagateHeaders: { fromClientToSubgraphs: ({ request }) => ownerHeaders(request, 'admin-app') },
  prometheus: {
    // Its outgoing-fetch metric throws on supergraph loading (a request without a method);
    // subgraph timings are still in graphql_gateway_subgraph_execute_duration.
    metrics: { graphql_gateway_fetch_duration: false },
  },
});
