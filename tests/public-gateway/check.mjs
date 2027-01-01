// The public API as it is in production, where only saved queries run (a local platform allows all, so
// `make e2e` can't tell): one asked by GET works and may be kept for a minute, an answer with errors
// may not, an error from a service tells nothing of it, a query that costs too much is told so, query text is
// refused, and a query saved while the gateway runs is found. And the proxy compresses text, not pictures, and
// keeps search engines away from what names its `noindex`. Runs the repository's real gateway config and proxy
// middlewares in a throwaway compose project of its own; it never touches the local platform.
// Run: node tests/public-gateway/check.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const config = fileURLToPath(new URL('compose.yaml', import.meta.url));
const project = 'hub-public-gateway-check-' + process.pid;
const folder = mkdtempSync(join(tmpdir(), 'public-gateway-'));
chmodSync(folder, 0o755);
const id = (document) => createHash('sha256').update(document).digest('hex');
function save(name, document) {
  const file = join(folder, name + '.graphql');
  writeFileSync(file + '.tmp', document);
  chmodSync(file + '.tmp', 0o644);
  renameSync(file + '.tmp', file);
}
const lines = 'query Lines($count: Int!) { fixtureLines(count: $count) }\n';
const broken = 'query Broken { fixtureLines(count: 1) fixtureBroken }\n';
const address = 'query Address($slug: String!) { fixtureAddress(slug: $slug) }\n';
const down = 'query Down { fixtureDown }\n';
const costly = 'query Costly { fixtureStages { next { name } } }\n';
const later = 'query Later($count: Int!) { later: fixtureLines(count: $count) }\n';
const never = 'query Never { fixtureLines(count: 2) }\n';
save('lines', lines);
save('broken', broken);
save('address', address);
save('down', down);
save('costly', costly);

function compose(...args) {
  return execFileSync('docker', ['compose', '-f', config, '-p', project, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PUBLIC_FIXTURE_OPERATIONS_DIR: folder },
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

const KEPT = 'public, max-age=60';

try {
  compose('up', '-d');
  const gateway = 'http://' + compose('port', 'gateway-public', '4000');
  const fixture = 'http://' + compose('port', 'fixture', '8080');
  const proxy = 'http://' + compose('port', 'proxy', '8080');
  await waitFor(fixture + '/fixture/calls');
  await waitFor(gateway + '/readiness');
  const calls = async () => (await (await fetch(fixture + '/fixture/calls')).json()).calls;
  const get = async (parameters, base = gateway, headers = {}) => {
    const response = await fetch(`${base}/graphql?${new URLSearchParams(parameters)}`, { headers });
    return { response, kept: response.headers.get('cache-control'), body: await response.json() };
  };
  const post = async (payload) => {
    const response = await fetch(gateway + '/graphql', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return { response, kept: response.headers.get('cache-control'), body: await response.json() };
  };
  const refused = (answer, what) => {
    assert.ok(answer.body.errors?.length > 0 && answer.body.data == null, `${what} was answered: ${JSON.stringify(answer.body)}`);
    assert.equal(answer.kept, 'no-store', `${what} may be kept`);
  };

  // A saved query asked by GET: answered, and kept for a minute. By POST: answered, not kept.
  const variables = JSON.stringify({ count: 2 });
  const two = { fixtureLines: ['Lantern Way, stage 1', 'Lantern Way, stage 2'] };
  const asked = await get({ documentId: id(lines), variables });
  assert.deepEqual([asked.response.status, asked.body, asked.kept], [200, { data: two }, KEPT]);
  const posted = await post({ documentId: id(lines), variables: { count: 2 } });
  assert.deepEqual([posted.response.status, posted.body, posted.kept], [200, { data: two }, 'no-store']);

  // A service that answers an error, one that refuses a variable (anyone can send this one) and one that is
  // down: the same fixed text, nothing else of the service, and not kept. What else was asked for comes.
  const failed = async (parameters, data, what) => {
    const { response, kept, body } = await get(parameters);
    const errors = [{ message: 'Unexpected error.', path: [Object.keys(data).at(-1)] }];
    assert.deepEqual([response.status, body, kept], [200, { data, errors }, 'no-store'], what);
    assert.equal(response.headers.get('x-fixture-secret'), null, what + ' set a header');
  };
  await failed({ documentId: id(broken) }, { fixtureLines: ['Lantern Way, stage 1'], fixtureBroken: null }, 'a broken service');
  assert.deepEqual((await get({ documentId: id(address), variables: '{"slug":"owl-rock"}' })).body, { data: { fixtureAddress: 'lantern-way' } });
  await failed({ documentId: id(address), variables: '{"slug":"\\ud800"}' }, { fixtureAddress: null }, 'half a character');
  await failed({ documentId: id(down) }, { fixtureDown: null }, 'a service that is down');

  // A variable that is missing: the gateway's own error, which still says so.
  const incomplete = await get({ documentId: id(lines) });
  refused(incomplete, 'a saved query without its variable');
  assert.match(incomplete.body.errors[0].message, /\$count/);

  // A query that costs too much (100 stages, each with 100 next ones): the gateway's own error too, though it
  // names a field. It is in no log, so the answer has to say it. The service is not asked.
  const before = await calls();
  const expensive = await get({ documentId: id(costly) });
  assert.deepEqual([expensive.body.data, expensive.kept], [{ fixtureStages: null }, 'no-store']);
  assert.deepEqual(expensive.body.errors.map((error) => [error.message, error.extensions]), [
    ['Operation estimated cost 10100 exceeded configured maximum 5000', { code: 'COST_ESTIMATED_TOO_EXPENSIVE', cost: { estimated: 10_100, max: 5000 } }],
  ]);

  // Query text and introspection are refused before the subgraph is reached, also beside a known id.
  refused(await get({ query: never }), 'query text by GET');
  refused(await post({ query: never }), 'query text by POST');
  refused(await get({ documentId: id(lines), query: never, variables }), 'query text beside a known id');
  refused(await post({ query: '{ __schema { queryType { name } } }' }), 'introspection');
  refused(await get({}), 'no query at all');
  assert.equal(await calls(), before, 'a refused request reached the subgraph');

  // An unknown id has the folder read again, but not at every question. (It was read at the start:
  // by now that is long enough ago, or this waits.)
  await sleep(5_000);
  refused(await get({ documentId: id(never) }), 'an unknown id');
  save('later', later);
  refused(await get({ documentId: id(later), variables }), 'a query saved a moment after the folder was read');
  await sleep(5_000);
  const found = await get({ documentId: id(later), variables });
  assert.deepEqual([found.body, found.kept], [{ data: { later: two.fixtureLines } }, KEPT]);
  assert.equal((await get({ documentId: id(lines), variables })).kept, KEPT, 'a query known from the start was lost');

  // Through the proxy: a long answer is compressed, a picture is not, nor anything nobody asked for.
  const long = { documentId: id(lines), variables: JSON.stringify({ count: 500 }) };
  for (const encoding of ['gzip', 'br']) {
    const { response, kept, body } = await get(long, proxy, { 'accept-encoding': encoding });
    assert.deepEqual([response.headers.get('content-encoding'), kept, body.data.fixtureLines.length], [encoding, KEPT, 500]);
    assert.match(response.headers.get('vary') ?? '', /accept-encoding/i);
  }
  assert.equal((await get(long, proxy, { 'accept-encoding': 'identity' })).response.headers.get('content-encoding'), null);
  const picture = await fetch(proxy + '/pictures/owl-rock', { headers: { 'accept-encoding': 'gzip, br' } });
  assert.deepEqual([picture.headers.get('content-encoding'), (await picture.arrayBuffer()).byteLength], [null, 20_000]);

  // And `noindex`: on what the service answers, whatever that says of it itself, on a refusal of the proxy's
  // own, and not where it isn't named.
  const robots = async (path) => (await fetch(proxy + path)).headers.get('x-robots-tag');
  assert.deepEqual([await robots('/pictures/owl-rock'), await robots('/pictures/none'), await robots('/graphql')], ['noindex', 'noindex', null]);
  const many = await Promise.all(Array.from({ length: 5 }, () => fetch(proxy + '/pictures/owl-rock?limited')));
  const limited = many.find((response) => response.status === 429);
  assert.equal(limited?.headers.get('x-robots-tag'), 'noindex', 'an answer of the rate limit has no noindex');

  console.log('Public gateway check passed: saved queries by GET are answered and kept for a minute, answers with errors are not kept and tell nothing of the service, a query that costs too much is told so, query text is refused, a query saved later is found, and the proxy compresses text but no pictures and adds noindex.');
} catch (error) {
  try { console.error(compose('logs', '--no-color')); } catch { /* nothing to show */ }
  throw error;
} finally {
  compose('down', '--remove-orphans', '--timeout', '1');
  rmSync(folder, { recursive: true, force: true });
}
