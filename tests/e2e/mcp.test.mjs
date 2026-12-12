// gateway-mcp, Claude's door: an MCP client (the official TypeScript SDK) connects the way the
// Claude apps do: the 401 points to the protected resource metadata, which names Dex; the login
// happens in the browser at Dex; then the tools. The fixture subgraph's tools come from
// tests/fixture-subgraph/mcp-tools.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { env, openBrowser } from './helpers.mjs';

const MCP_URL = `https://${env.ADMIN_HOST}/mcp`;
// The `claude` client's local redirect address (platform/identity/config.yaml).
const REDIRECT = 'http://localhost:33418/callback';

/** What an MCP client keeps between requests: its client id, the PKCE verifier and the tokens. */
function memoryAuthProvider() {
  const memory = {};
  return {
    memory,
    get redirectUrl() {
      return REDIRECT;
    },
    get clientMetadata() {
      return { client_name: 'e2e', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' };
    },
    clientInformation: () => ({ client_id: 'claude' }),
    tokens: () => memory.tokens,
    saveTokens: (tokens) => {
      memory.tokens = tokens;
    },
    redirectToAuthorization: (url) => {
      memory.authorizationUrl = url;
    },
    saveCodeVerifier: (verifier) => {
      memory.verifier = verifier;
    },
    codeVerifier: () => memory.verifier,
  };
}

/** Logs in at Dex's password page in the browser and returns the authorization code. */
async function logInAtDex(context, authorizationUrl, email) {
  const page = await context.newPage();
  // Dex redirects the browser there; the request itself fails, as nothing listens.
  const callback = page.waitForRequest((request) => request.url().startsWith(REDIRECT));
  await page.goto(authorizationUrl.toString());
  await page.locator('input[name=login]').fill(email);
  await page.locator('input[name=password]').fill(env.ADMIN_PASSWORD);
  await page.locator('button[type=submit]').click();
  // MCP clients ask with prompt=consent, so Dex asks once to grant access.
  await page.getByRole('button', { name: 'Grant Access' }).click();
  const code = new URL((await callback).url()).searchParams.get('code');
  assert.ok(code, 'Dex sent the browser back with a code');
  await page.close();
  return code;
}

/** Connects an MCP client as `email`, logging in when the server asks for it. */
async function connect(context, email) {
  const provider = memoryAuthProvider();
  const transport = () => new StreamableHTTPClientTransport(new URL(MCP_URL), { authProvider: provider });
  try {
    const client = new Client({ name: 'e2e', version: '1.0.0' });
    await client.connect(transport());
    return client;
  } catch (error) {
    if (!(error instanceof UnauthorizedError)) throw error;
  }
  const code = await logInAtDex(context, provider.memory.authorizationUrl, email);
  await transport().finishAuth(code);
  const client = new Client({ name: 'e2e', version: '1.0.0' });
  await client.connect(transport());
  return client;
}

test('MCP: without a token the answer points to the login; GET gets 405; the admin app stays beside it', async () => {
  const answer = await fetch(MCP_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(answer.status, 401);
  const metadataUrl = `https://${env.ADMIN_HOST}/.well-known/oauth-protected-resource/mcp`;
  assert.match(answer.headers.get('www-authenticate') ?? '', new RegExp(`resource_metadata="${metadataUrl}"`));

  const metadata = await (await fetch(metadataUrl)).json();
  assert.equal(metadata.resource, MCP_URL);
  assert.deepEqual(metadata.authorization_servers, [`https://${env.AUTH_HOST}/dex`]);

  assert.equal((await fetch(MCP_URL)).status, 405, 'no event stream on GET');
  // The admin app itself is still served on that address.
  assert.match((await fetch(`https://${env.ADMIN_HOST}/`)).headers.get('content-type') ?? '', /text\/html/);
});

test('MCP: Claude logs in at Dex and uses the tools; tools of services that are not running are left out', async (t) => {
  const context = await openBrowser(t);
  const client = await connect(context, env.ADMIN_EMAIL);
  t.after(() => client.close());

  const { tools } = await client.listTools();
  const fixture = tools.find((tool) => tool.name === 'fixture_admin');
  assert.ok(fixture, `fixture_admin is offered (got ${tools.map((tool) => tool.name).join(', ')})`);
  assert.equal(fixture.description, "Reads the fixture subgraph's admin field.");
  assert.equal(fixture.annotations?.readOnlyHint, true);
  assert.equal(tools.find((tool) => tool.name === 'absent_create'), undefined, 'the absent service’s tool is left out');

  const result = await client.callTool({ name: 'fixture_admin', arguments: {} });
  assert.equal(result.isError, false);
  assert.deepEqual(JSON.parse(result.content[0].text), { fixtureAdmin: 'admin answer' });
  // gateway-mcp calls the services as the owner too.
  const caller = await client.callTool({ name: 'fixture_caller', arguments: {} });
  assert.deepEqual(JSON.parse(caller.content[0].text), { fixtureCaller: `Bearer ${env.OWNER_TOKEN}` });
});

test('MCP: another account can log in at Dex but is refused', async (t) => {
  const context = await openBrowser(t);
  await assert.rejects(connect(context, 'someone-else@example.com'), /403|Forbidden/);
});
