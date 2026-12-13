// gateway-mcp: Claude's door, an MCP server at /mcp. The same rules as gateway-admin (a valid
// identity-provider token for the one allowed, verified email address), but only tokens issued
// to the `claude` client, and only the GraphQL operations listed as tools: its only endpoint is
// /mcp, which speaks MCP, not GraphQL.
//
// MCP login (the MCP authorization specification): a request without a valid token gets 401
// with a `WWW-Authenticate` header pointing to this server's protected resource metadata, which
// names the identity provider; the client logs in there (Authorization Code with PKCE).
import {
  createRemoteJwksSigningKeyProvider,
  defineConfig,
  extractFromHeader,
  type GatewayPlugin,
} from '@graphql-hive/gateway';
import { useMCP } from '@graphql-hive/plugin-mcp';
import { GraphQLError, print, type FieldNode, type OperationDefinitionNode } from 'graphql';
import { existsSync, readFileSync } from 'node:fs';
// Shared with gateway-public's MCP server: reading tool files, keeping the usable ones.
import { toolName, toolOperations, usableTools } from './mcp-tools.ts';

function env(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
}

const MCP_PATH = '/mcp';
// On the admin app's address, beside its /graphql: admin.<domain>/mcp.
const RESOURCE = `https://${env('ADMIN_HOST')}${MCP_PATH}`;
const METADATA_PATHS = ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource'];
const SCOPES = 'openid email profile offline_access';
// The tool files: the platform's (one per service) and, locally, the end-to-end check's.
const TOOL_FOLDERS = ['/gateway/tools', '/gateway/test-tools'];
// `{ADMIN_URL}` in a tool file (a description, typically) becomes the admin app's address, so a
// tool can point the owner to a page there (a file, the upload screen).
const ADMIN_URL = `https://${env('ADMIN_HOST')}`;
// The composed admin API, written by bin/compose-schema; it restarts this gateway when it changes.
const ADMIN_SCHEMA = '/gateway/supergraph/admin.schema.graphql';

/** True when the token's claims carry the allowed email address, verified. */
function isAllowed(claims: Record<string, unknown> | undefined, allowedEmail: string): boolean {
  const email = typeof claims?.email === 'string' ? claims.email.toLowerCase() : null;
  return claims?.email_verified === true && email === allowedEmail.toLowerCase();
}

/**
 * The MCP login around the gateway's token check (the `jwt` option below):
 * - answers the protected resource metadata, and 405 for anything but POST on /mcp
 *   (this server offers no event stream);
 * - adds the `WWW-Authenticate` header to 401 answers, so a client knows where to log in;
 * - refuses any token whose email is not the allowed one before the request is handled, so
 *   another account never sees the tool list (`initialize` and `tools/list` execute nothing,
 *   so the execute-time check alone would not cover them). It decodes the token without
 *   verifying it: the gateway's token check verifies it as well and refuses it if invalid, so
 *   this check can only refuse more, never let more in.
 */
function mcpLogin(issuer: string, allowedEmail: string): GatewayPlugin {
  return {
    onRequest({ url, request, endResponse, fetchAPI }) {
      if (METADATA_PATHS.includes(url.pathname)) {
        endResponse(
          fetchAPI.Response.json({
            resource: RESOURCE,
            authorization_servers: [issuer],
            scopes_supported: SCOPES.split(' '),
            bearer_methods_supported: ['header'],
          }),
        );
      } else if (url.pathname === MCP_PATH && request.method !== 'POST') {
        endResponse(new fetchAPI.Response(null, { status: 405, headers: { allow: 'POST' } }));
      }
    },
    onRequestParse({ request, endResponse, fetchAPI }) {
      const token = request.headers.get('authorization')?.replace(/^Bearer /i, '') ?? '';
      let claims: Record<string, unknown> | undefined;
      try {
        claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
      } catch {
        return; // not a token at all: the gateway's token check answers
      }
      if (!isAllowed(claims, allowedEmail)) {
        endResponse(
          fetchAPI.Response.json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Forbidden' } }, { status: 403 }),
        );
      }
    },
    onResponse({ request, response }) {
      if (response.status === 401 && new URL(request.url).pathname === MCP_PATH) {
        response.headers.set(
          'www-authenticate',
          `Bearer resource_metadata="https://${env('ADMIN_HOST')}${METADATA_PATHS[0]}", scope="${SCOPES}"`,
        );
      }
    },
  };
}

/** The same check when a tool runs, as in gateway-admin. */
function allowedEmailOnly(allowedEmail: string): GatewayPlugin {
  return {
    onExecute({ args, setResultAndStopExecution }) {
      const claims = (args.contextValue as { jwt?: { payload?: Record<string, unknown> } }).jwt?.payload;
      if (!isAllowed(claims, allowedEmail)) {
        setResultAndStopExecution({
          errors: [new GraphQLError('Forbidden', { extensions: { code: 'FORBIDDEN', http: { status: 403 } } })],
        });
      }
    },
  };
}

/**
 * Mutations Claude should always ask about, though nothing is deleted: `createShare` makes a
 * private file downloadable by anyone with the link.
 */
const ALWAYS_ASK = new Set(['createShare']);

/**
 * How Claude may treat a tool, from the operation itself: queries only read; mutations write;
 * the `delete…` and `revoke…` ones (which cannot be undone, or only within 30 days) and those
 * in ALWAYS_ASK are destructive (MCP assumes destructive unless told otherwise). In the Claude
 * app a destructive tool asks for approval by default.
 */
function annotations(operation: OperationDefinitionNode) {
  if (operation.operation === 'query') return { readOnlyHint: true, openWorldHint: false };
  const field = (operation.selectionSet.selections[0] as FieldNode).name.value;
  const destructive = field.startsWith('delete') || field.startsWith('revoke') || ALWAYS_ASK.has(field);
  return { readOnlyHint: false, destructiveHint: destructive, openWorldHint: false };
}

export const gatewayConfig = defineConfig({
  // The same composed admin supergraph as gateway-admin (placeholder until a service is composed).
  supergraph: () =>
    readFileSync(existsSync('/gateway/supergraph/admin.graphql') ? '/gateway/supergraph/admin.graphql' : '/gateway/no-services.graphql', 'utf8'),
  pollingInterval: 10_000,
  // The only endpoint: the MCP plugin answers MCP here; plain GraphQL is refused.
  graphqlEndpoint: MCP_PATH,
  landingPage: false,
  graphiql: false,
  jwt: {
    signingKeyProviders: [createRemoteJwksSigningKeyProvider({ jwksUri: env('IDENTITY_JWKS_URL') })],
    tokenLookupLocations: [extractFromHeader({ name: 'authorization', prefix: 'Bearer' })],
    tokenVerification: {
      issuer: env('IDENTITY_ISSUER'),
      // Only tokens issued to Claude's client: the MCP specification asks a server to accept
      // only tokens meant for it.
      audience: env('ALLOWED_APPS').split(','),
      algorithms: ['RS256'],
    },
    reject: { missingToken: true, invalidToken: true },
  },
  plugins: (ctx) => {
    const tools = usableTools(toolOperations(TOOL_FOLDERS, { ADMIN_URL }), ADMIN_SCHEMA, ctx.log);
    ctx.log.info(`MCP tools: ${tools.map(toolName).join(', ') || 'none'}`);
    return [
      mcpLogin(env('IDENTITY_ISSUER'), env('ADMIN_EMAIL')),
      allowedEmailOnly(env('ADMIN_EMAIL')),
      useMCP(ctx, {
        name: 'personal-hub',
        version: '1.0.0',
        operationsStr: tools.map((operation) => print(operation)).join('\n\n') || undefined,
        // Names, descriptions and inputs come from the operations; these entries add the
        // annotations, and switch off output schemas: the plugin types custom scalars (DateTime)
        // as objects there, so a client that checks results against the schema would refuse
        // them. Results come back as JSON text instead.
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
    fromClientToSubgraphs: ({ request }) => ({
      'x-correlation-id': request.headers.get('x-correlation-id'),
      // The caller is the owner (the login was checked above): the platform's services that
      // check callers (files, shares) see it by this token (contract/files.md); others ignore it.
      authorization: `Bearer ${env('OWNER_TOKEN')}`,
    }),
  },
  prometheus: {
    // As in gateway-admin: this metric throws on supergraph loading.
    metrics: { graphql_gateway_fetch_duration: false },
  },
});
