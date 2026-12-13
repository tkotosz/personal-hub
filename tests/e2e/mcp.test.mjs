// gateway-mcp, Claude's door: an MCP client (the official TypeScript SDK) connects the way the
// Claude apps do: the 401 points to the protected resource metadata, which names Dex; the login
// happens in the browser at Dex; then the tools. The fixture subgraph's tools come from
// tests/fixture-subgraph/mcp-tools.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { env, openBrowser } from './helpers.mjs';
import { connect, MCP_URL } from './mcp-client.mjs';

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
  assert.equal(tools.find((tool) => tool.name === 'fixture_absent_create'), undefined, 'the absent service’s tool is left out');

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
