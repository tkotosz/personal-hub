// Which client is calling: gateway-admin puts `x-hub-client` (and the owner's token) on every
// subgraph request: always `admin-app` on `/graphql`, whatever the client sends; on Admin MCP's
// private entry the agent that Admin MCP names (`claude`, `chatgpt`, `gemini`, `muse`), and nothing else.
// Runs the repository's real gateway configs against a fixture subgraph in a throwaway compose
// project of its own; it never touches the local platform. Run: node tests/gateway-client/check.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const config = fileURLToPath(new URL('compose.yaml', import.meta.url));
const project = 'hub-gateway-client-check-' + process.pid;
// Admin MCP's manifest: the one fixture operation, and the private entry's credential.
const operation = 'query FixtureClient { fixtureClient }';
const operationId = 'sha256:' + createHash('sha256').update(operation).digest('hex');
const folder = mkdtempSync(join(tmpdir(), 'gateway-client-'));
chmodSync(folder, 0o755);
writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ version: 1, operations: { [operationId]: operation } }));
chmodSync(join(folder, 'manifest.json'), 0o644);
const secret = randomBytes(32).toString('hex');
function compose(...args) {
  return execFileSync('docker', ['compose', '-f', config, '-p', project, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ADMIN_MCP_FIXTURE_SECRET: secret, ADMIN_MCP_FIXTURE_MANIFEST_DIR: folder },
  }).trim();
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
  const tokens = await (await waitFor(fixture + '/fixture/tokens')).json();
  await waitFor(admin + '/readiness');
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

  // Admin MCP's private entry: its operations arrive as the agent it names.
  const entry = (credential, headers = {}) => fetch(admin + '/internal/admin-mcp/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(credential ? { authorization: `Bearer ${credential}` } : {}), ...headers },
    body: JSON.stringify({ id: operationId }),
  });
  for (const agent of ['claude', 'chatgpt', 'gemini', 'muse']) {
    assert.deepEqual(await seen(await entry(secret, { 'x-hub-client': agent })), { client: agent, authorization: owner });
  }

  // No valid token: refused before the subgraph is reached.
  const before = await calls();
  for (const token of [undefined, 'not-a-token', tokens.expired, tokens.wrongOwner, tokens.wrongAudience, tokens.claude]) {
    const response = await graphql(token, { 'x-hub-client': 'admin-app' });
    assert.ok(response.status >= 400, `gateway-admin let a bad token through (HTTP ${response.status})`);
  }
  for (const credential of [undefined, 'not-the-entry-secret', tokens.admin, tokens.claude, 'fixture-owner-token']) {
    const response = await entry(credential, { 'x-hub-client': 'claude' });
    assert.equal(response.status, 401, `the private entry let a wrong credential through (HTTP ${response.status})`);
  }
  // Nobody, or one that is no agent, is refused as well: the brain takes an unknown client for the owner.
  for (const client of [undefined, '', 'admin-app', 'owner', 'Claude', 'claude, chatgpt', 'automations']) {
    const response = await entry(secret, client === undefined ? {} : { 'x-hub-client': client });
    assert.equal(response.status, 400, `the private entry let the client ${client} through (HTTP ${response.status})`);
  }
  assert.equal(await calls(), before, 'a request without a valid token or agent reached the subgraph');

  console.log('Gateway client check passed: admin-app through gateway-admin, the agents through the Admin MCP entry, a client-sent x-hub-client ignored on the first and checked on the second, invalid tokens never reach the subgraph.');
} catch (error) {
  try { console.error(compose('logs', '--no-color')); } catch { /* nothing to show */ }
  throw error;
} finally {
  compose('down', '--remove-orphans', '--timeout', '1');
  rmSync(folder, { recursive: true, force: true });
}
