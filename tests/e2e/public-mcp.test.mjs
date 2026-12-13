// The public MCP server (gateway-public at api.<domain>/mcp): anyone connects without login and
// gets the public tools only. The fixture subgraph's public tools come from
// tests/fixture-subgraph/public-mcp-tools.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { env, eventually } from './helpers.mjs';

const PUBLIC_MCP_URL = `https://${env.API_HOST}/mcp`;

/** Connects without any login, as an assistant someone added the public server to. */
async function connect() {
  const client = new Client({ name: 'e2e-public', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(PUBLIC_MCP_URL)));
  return client;
}

test('public MCP: no login; the public tools only, all read-only; private fields are never offered', async (t) => {
  const client = await connect();
  t.after(() => client.close());

  // The gateway restarts after composition (its tools are checked against the public API at
  // start), so the fixture's tool may take a moment to appear.
  const tools = await eventually(async () => {
    const { tools } = await client.listTools();
    return tools.some((tool) => tool.name === 'fixture_public') ? tools : undefined;
  });
  assert.ok(tools, 'fixture_public is offered');
  for (const tool of tools) assert.equal(tool.annotations?.readOnlyHint, true, `${tool.name} is read-only`);
  const names = tools.map((tool) => tool.name);
  assert.ok(!names.includes('fixture_admin_from_public'), 'a tool asking for a private field is left out');
  assert.ok(!names.some((name) => name === 'fixture_admin' || name.startsWith('files_') || name.startsWith('shares_')), 'no private tools');

  const result = await client.callTool({ name: 'fixture_public', arguments: {} });
  assert.equal(result.isError, false);
  assert.deepEqual(JSON.parse(result.content[0].text), { fixturePublic: 'public answer' });
});

test('public MCP: speaks MCP only (no GraphQL of its own), GET gets 405, no login hints', async () => {
  const graphql = await fetch(PUBLIC_MCP_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: '{ fixturePublic }' }),
  });
  const answer = await graphql.json();
  assert.equal(answer.data, undefined, 'a plain GraphQL query is not run');
  assert.ok(answer.error, 'answered as a JSON-RPC error');

  assert.equal((await fetch(PUBLIC_MCP_URL)).status, 405);

  const list = await fetch(PUBLIC_MCP_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(list.status, 200);
  assert.equal(list.headers.get('www-authenticate'), null);
  assert.equal((await fetch(`https://${env.API_HOST}/.well-known/oauth-protected-resource/mcp`)).status, 404);
});
