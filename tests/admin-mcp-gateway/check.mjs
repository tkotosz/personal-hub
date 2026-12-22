import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const read = 'query FixtureRead($value: String!) { fixtureRead(value: $value) }';
const write = 'mutation FixtureWrite($value: String!) { fixtureWrite(value: $value) }';
const id = (document) => 'sha256:' + createHash('sha256').update(document).digest('hex');
const folder = mkdtempSync(join(tmpdir(), 'admin-mcp-gateway-'));
chmodSync(folder, 0o755);
const manifest = join(folder, 'manifest.json');
// Written only once the gateway runs: it must start without one, and see it without a restart.
function writeManifest() {
  writeFileSync(manifest + '.tmp', JSON.stringify({ version: 1, operations: { [id(read)]: read, [id(write)]: write } }));
  chmodSync(manifest + '.tmp', 0o644);
  renameSync(manifest + '.tmp', manifest);
}
const secrets = [randomBytes(32).toString('hex'), randomBytes(32).toString('hex')];

const config = fileURLToPath(new URL('compose.yaml', import.meta.url));
const project = 'hub-mcp-gateway-test-' + process.pid;
function compose(...args) {
  return execFileSync('docker', ['compose', '-f', config, '-p', project, ...args], {
    env: { ...process.env, MCP_FIXTURE_MANIFEST_DIR: folder, MCP_FIXTURE_SERVICE_SECRETS: secrets.join(',') },
    encoding: 'utf8',
  }).trim();
}

async function waitFor(url) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const response = await fetch(url, { signal: AbortSignal.timeout(1000) }).catch(() => null);
    if (response?.ok) return response;
    await sleep(250);
  }
  throw new Error(`Fixture did not become ready at ${url}`);
}

try {
  compose('up', '-d');
  const gateway = 'http://' + compose('port', 'gateway', '4000');
  const fixture = 'http://' + compose('port', 'fixture', '8080');
  const proxy = 'http://' + compose('port', 'proxy', '8080');
  const tokens = await (await waitFor(fixture + '/fixture/tokens')).json();
  await waitFor(gateway + '/readiness');
  const privatePath = '/internal/admin-mcp/graphql';

  function post(path, credential, payload, headers = {}) {
    return fetch(gateway + path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        // Admin MCP says which agent is calling; the browser's route takes no notice of it
        'x-hub-client': 'claude',
        ...(credential ? { authorization: `Bearer ${credential}` } : {}),
        ...headers,
      },
      body: JSON.stringify(payload),
    });
  }
  // Node's Fetch implementation sets Host from the URL. Send the real router's Host
  // header over a loopback connection without relying on DNS resolution.
  function proxyPost(path, credential, payload) {
    return new Promise((resolve, reject) => {
      const req = request(proxy + path, {
        method: 'POST',
        headers: {
          host: 'admin.localhost',
          'content-type': 'application/json',
          authorization: `Bearer ${credential}`,
        },
      }, async (response) => {
        try {
          const chunks = [];
          for await (const chunk of response) chunks.push(chunk);
          resolve(new Response(Buffer.concat(chunks), { status: response.statusCode }));
        } catch (error) {
          reject(error);
        }
      });
      req.on('error', reject).setTimeout(5000, () => req.destroy(new Error('Proxy request timed out')));
      req.end(JSON.stringify(payload));
    });
  }
  const browser = await proxyPost('/graphql', tokens.browser, { query: '{ fixtureOther }' });
  assert.equal(browser.status, 200);
  assert.deepEqual(await browser.json(), { data: { fixtureOther: 'browser result' } });

  for (const credential of [undefined, secrets[0], tokens.agent, tokens.expired, tokens.wrongIssuer, tokens.wrongOwner, tokens.unverifiedOwner]) {
    const response = await post('/graphql', credential, { query: '{ fixtureOther }' });
    assert.ok(response.status >= 400, `browser GraphQL accepted an unrelated credential (HTTP ${response.status})`);
  }

  // No manifest yet: the gateway runs, and every operation is unknown.
  assert.equal((await post(privatePath, secrets[0], { id: id(read), variables: { value: 'x' } })).status, 404);
  writeManifest();
  assert.equal((await post(privatePath, secrets[0], { id: id(read), variables: { value: 'x' } })).status, 200,
    'a manifest written later is read without a restart');

  const before = await (await fetch(fixture + '/fixture/calls')).json();
  for (const credential of [undefined, 'not-the-service-secret', tokens.browser, tokens.agent, 'fake-fixture-owner']) {
    assert.equal((await post(privatePath, credential, { id: id(read), variables: { value: 'sample' } })).status, 401);
  }
  assert.equal((await fetch(gateway + privatePath, { headers: { authorization: 'Bearer ' + secrets[0] } })).status, 405);
  const input = { id: id(read), variables: { value: 'sample' } };
  assert.equal((await proxyPost(privatePath, secrets[0], input)).status, 404);
  assert.equal((await post(privatePath, secrets[0], { ...input, query: '{ fixtureOther }' })).status, 400);
  assert.equal((await post(privatePath, secrets[0], { ...input, operationName: 'FixtureOther' })).status, 400);
  assert.equal((await post(privatePath, secrets[0], { ...input, extensions: { persistedQuery: { sha256Hash: id(read) } } })).status, 400);
  assert.equal((await post(privatePath, secrets[0], { ...input, authorization: 'override' })).status, 400);
  assert.equal((await post(privatePath, secrets[0], input, { 'x-forwarded-authorization': 'override' })).status, 400);
  assert.equal((await post(privatePath + '?query=fixtureOther', secrets[0], input)).status, 400);
  assert.equal((await post(privatePath, secrets[0], { ...input, variables: [] })).status, 400);
  assert.equal((await post(privatePath, secrets[0], [input])).status, 400);
  assert.equal((await post(privatePath, secrets[0], { id: id('{ fixtureOther }') })).status, 404);
  assert.equal((await post(privatePath, secrets[0], { ...input, variables: { value: 'x'.repeat(65_536) } })).status, 413);
  assert.deepEqual(await (await fetch(fixture + '/fixture/calls')).json(), before);

  const trace = '4bf92f3577b34da6a3ce929d0e0e4736';
  const readResponse = await post(privatePath, secrets[0], input, {
    'x-correlation-id': 'read-test',
    traceparent: `00-${trace}-00f067aa0ba902b7-01`,
  });
  assert.equal(readResponse.status, 200);
  assert.equal(readResponse.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await readResponse.json(), { data: { fixtureRead: 'sample:read-test' } });
  const seen = await (await fetch(fixture + '/fixture/traceparent')).json();
  assert.equal(seen.traceparent?.split('-')[1], trace, "the caller's trace goes on to the services");
  const writeResponse = await post(privatePath, secrets[1], { id: id(write), variables: { value: 'changed' } });
  assert.equal(writeResponse.status, 200);
  assert.deepEqual(await writeResponse.json(), { data: { fixtureWrite: 'changed:-' } });
  const logs = compose('logs', '--no-color', 'gateway');
  for (const sensitive of [...secrets, ...Object.values(tokens), 'fake-fixture-owner', 'sample', 'changed']) {
    assert.ok(!logs.includes(sensitive), 'Gateway logs included credentials or operation data');
  }
  console.log('Hive Gateway 3.0.2 private read and mutation, credential rotation overlap, browser auth, Traefik routing and redaction checks passed.');
} catch (error) {
  console.error(compose('logs', '--no-color'));
  throw error;
} finally {
  compose('down', '--remove-orphans');
  rmSync(folder, { recursive: true, force: true });
}
