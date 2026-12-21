// Admin MCP, Claude's door: an MCP client (the official TypeScript SDK) connects the way the
// Claude apps do: the 401 points to the protected resource metadata, which names Dex; the login
// happens in the browser at Dex as the `claude` client; then the curated tools, which run
// through gateway-admin's private entry. `search` is one of them (the search platform service
// always runs here); the tools of services not running locally are left out of the manifest.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { env, openBrowser } from './helpers.mjs';
import { connect, MCP_URL } from './mcp-client.mjs';

test('MCP: without a token the answer points to the login; GET gets 405; the admin app stays beside it', async () => {
  const answer = await fetch(MCP_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(answer.status, 401);
  const metadataUrl = `https://${env.ADMIN_HOST}/.well-known/oauth-protected-resource/mcp`;
  assert.match(answer.headers.get('www-authenticate') ?? '', new RegExp(`resource_metadata="${metadataUrl}"`));

  const metadata = await (await fetch(metadataUrl)).json();
  assert.equal(metadata.resource, MCP_URL);
  assert.deepEqual(metadata.authorization_servers, [`https://${env.AUTH_HOST}/dex`]);
  assert.deepEqual(metadata.scopes_supported, ['openid', 'email', 'profile', 'offline_access']);

  assert.equal((await fetch(MCP_URL)).status, 405, 'no event stream on GET');
  // The admin app itself is still served on that address.
  assert.match((await fetch(`https://${env.ADMIN_HOST}/`)).headers.get('content-type') ?? '', /text\/html/);
});

test("MCP: gateway-admin's private entry has no route from outside", async () => {
  const answer = await fetch(`https://${env.ADMIN_HOST}/internal/admin-mcp/graphql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'sha256:0' }),
  });
  // The admin app's catch-all answers, never the gateway.
  assert.notEqual(answer.headers.get('content-type')?.split(';')[0], 'application/json');
});

test('MCP: Claude logs in at Dex and uses the curated tools', async (t) => {
  const context = await openBrowser(t);
  const client = await connect(context, env.ADMIN_EMAIL);
  t.after(() => client.close());

  const { tools } = await client.listTools();
  const search = tools.find((tool) => tool.name === 'search');
  assert.ok(search, `search is offered (got ${tools.map((tool) => tool.name).join(', ')})`);
  assert.equal(search.annotations?.readOnlyHint, true);
  assert.equal(tools.find((tool) => tool.name.startsWith('fixture_')), undefined, "services' tool files are not Claude's tools");

  const result = await client.callTool({ name: 'search', arguments: { query: 'e2e-nothing-matches', first: 5 } });
  assert.equal(result.isError, false, JSON.stringify(result.content));
  assert.deepEqual(result.structuredContent, JSON.parse(result.content[0].text));
  assert.ok(Array.isArray(result.structuredContent.nodes));
});

test('MCP: another account can log in at Dex but is refused', async (t) => {
  const context = await openBrowser(t);
  await assert.rejects(connect(context, 'someone-else@example.com'));
});
