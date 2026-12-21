// Which client is calling: gateway-admin and gateway-mcp put `x-hub-client` (and the owner's
// token) on every subgraph request, a value fixed per gateway that a client cannot change.
// Runs the repository's real gateway configs against a fixture subgraph in a throwaway compose
// project of its own; it never touches the local platform. Run: node tests/gateway-client/check.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const config = fileURLToPath(new URL('compose.yaml', import.meta.url));
const project = 'hub-gateway-client-check-' + process.pid;
function compose(...args) {
  return execFileSync('docker', ['compose', '-f', config, '-p', project, ...args], { encoding: 'utf8' }).trim();
}

async function waitFor(url) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const response = await fetch(url, { signal: AbortSignal.timeout(1000) }).catch(() => null);
    if (response?.ok) return response;
    await sleep(500);
  }
  throw new Error(`Not ready: ${url}`);
}

const query = '{ fixtureClient }';
const owner = 'Bearer fixture-owner-token';

try {
  compose('up', '-d');
  const fixture = 'http://' + compose('port', 'fixture', '8080');
  const admin = 'http://' + compose('port', 'gateway-admin', '4000');
  const mcp = 'http://' + compose('port', 'gateway-mcp', '4000');
  const tokens = await (await waitFor(fixture + '/fixture/tokens')).json();
  await waitFor(admin + '/readiness');
  await waitFor(mcp + '/readiness');
  const calls = async () => (await (await fetch(fixture + '/fixture/calls')).json()).calls;

  const graphql = (token, headers = {}) => fetch(admin + '/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: JSON.stringify({ query }),
  });
  const seen = async (response) => {
    assert.equal(response.status, 200);
    return JSON.parse((await response.json()).data.fixtureClient);
  };

  // gateway-admin: the app's request arrives as admin-app, with the owner's token.
  assert.deepEqual(await seen(await graphql(tokens.admin)), { client: 'admin-app', authorization: owner });
  // A client naming itself changes nothing, whatever it sends.
  assert.deepEqual(await seen(await graphql(tokens.admin, { 'x-hub-client': 'claude' })), { client: 'admin-app', authorization: owner });
  assert.deepEqual(await seen(await graphql(tokens.admin, { 'x-hub-client': 'automations' })), { client: 'admin-app', authorization: owner });

  // gateway-mcp: a tool call arrives as claude.
  const rpc = async (token, body, headers = {}) => fetch(mcp + '/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }),
  });
  const result = async (response) => {
    assert.equal(response.status, 200);
    const text = await response.text();
    const data = text.split('\n').find((line) => line.startsWith('data:'))?.slice(5) ?? text;
    return JSON.parse(data).result;
  };
  const call = { method: 'tools/call', params: { name: 'fixture_client', arguments: {} } };
  const tools = await result(await rpc(tokens.claude, { method: 'tools/list' }));
  assert.ok(tools.tools.some((tool) => tool.name === 'fixture_client'), 'fixture_client is offered');
  const called = await result(await rpc(tokens.claude, call));
  assert.deepEqual(JSON.parse(JSON.parse(called.content[0].text).fixtureClient), { client: 'claude', authorization: owner });
  const named = await result(await rpc(tokens.claude, call, { 'x-hub-client': 'admin-app' }));
  assert.deepEqual(JSON.parse(JSON.parse(named.content[0].text).fixtureClient), { client: 'claude', authorization: owner });

  // No valid token: refused before the subgraph is reached.
  const before = await calls();
  for (const token of [undefined, 'not-a-token', tokens.expired, tokens.wrongOwner, tokens.wrongAudience, tokens.claude]) {
    const response = await graphql(token, { 'x-hub-client': 'admin-app' });
    assert.ok(response.status >= 400, `gateway-admin let a bad token through (HTTP ${response.status})`);
  }
  for (const token of [undefined, 'not-a-token', tokens.expired, tokens.wrongOwner, tokens.wrongAudience, tokens.admin]) {
    const response = await rpc(token, call, { 'x-hub-client': 'claude' });
    assert.ok(response.status >= 400, `gateway-mcp let a bad token through (HTTP ${response.status})`);
  }
  assert.equal(await calls(), before, 'a request without a valid token reached the subgraph');

  console.log('Gateway client check passed: admin-app through gateway-admin, claude through gateway-mcp, a client-sent x-hub-client ignored, invalid tokens never reach the subgraph.');
} catch (error) {
  try { console.error(compose('logs', '--no-color')); } catch { /* nothing to show */ }
  throw error;
} finally {
  compose('down', '--remove-orphans', '--timeout', '1');
}
