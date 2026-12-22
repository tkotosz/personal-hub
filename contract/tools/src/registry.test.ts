import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { adminMcpOperationsIn, operationsIn, policyOf, Registry, RegistryUnavailable, replaced, report, type CheckAnswer } from './registry.ts';

const refused: CheckAnswer = {
  id: '01a2',
  outcome: 'refused',
  published: [],
  changedServices: ['media'],
  changes: [{ variant: 'admin', level: 'breaking', kind: 'FIELD_REMOVED', message: 'MediaEntry.rating was removed.' }],
  brokenOperations: [{ variant: 'admin', source: 'mcp-tools/media.graphql', name: 'MediaList', message: 'Cannot query field "rating".' }],
};

test('a refused check says what it found, change by change', () => {
  assert.deepEqual(report(refused, 'compose'), [
    'schemas: REFUSED, check 01a2 (changed: media)',
    '  breaking  admin  MediaEntry.rating was removed.',
    '  broken    admin  mcp-tools/media.graphql MediaList: Cannot query field "rating".',
  ]);
});

test('a passed check says what it published, or that nothing changed', () => {
  const passed: CheckAnswer = { ...refused, outcome: 'passed', changes: [], brokenOperations: [] };
  assert.deepEqual(report({ ...passed, published: [{ variant: 'admin', id: '01a3', number: 7 }] }, 'compose'), [
    'schemas: passed, check 01a2 (changed: media); published admin version 7',
  ]);
  assert.deepEqual(report({ ...passed, changedServices: [] }, 'compose'), ['schemas: passed, check 01a2; nothing changed, nothing published']);
  assert.deepEqual(report(passed, 'deploy'), ['schemas: passed, check 01a2 (changed: media); nothing published (a check before a deploy)']);
});

test('the policy is refuse unless it says accept', () => {
  assert.equal(policyOf(undefined), 'refuse');
  assert.equal(policyOf(''), 'refuse');
  assert.equal(policyOf('refuse'), 'refuse');
  assert.equal(policyOf('accept'), 'accept');
  assert.throws(() => policyOf('yes'), /"refuse" or "accept"/);
});

test('the known operations of a folder are named by the prefix and the file; a missing folder has none', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'operations-'));
  await writeFile(join(folder, 'B.graphql'), 'query B { b }');
  await writeFile(join(folder, 'A.graphql'), 'query A { a }');
  await writeFile(join(folder, 'notes.txt'), 'not an operation');

  assert.deepEqual(await operationsIn(folder, 'public', 'public-operations'), [
    { variant: 'public', source: 'public-operations/A.graphql', document: 'query A { a }' },
    { variant: 'public', source: 'public-operations/B.graphql', document: 'query B { b }' },
  ]);
  assert.deepEqual(await operationsIn(join(folder, 'missing'), 'admin', 'mcp-tools'), []);
});

test('the registry checks each Admin MCP manifest document against the admin API', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'admin-mcp-operations-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, 'manifest.json');
  assert.deepEqual(await adminMcpOperationsIn(path, false), []);
  await assert.rejects(adminMcpOperationsIn(path, true), { code: 'ENOENT' });
  const document = 'query Fixture { fixtureOther }\n';
  const id = 'sha256:' + createHash('sha256').update(document).digest('hex');
  await writeFile(path, JSON.stringify({ version: 1, operations: { [id]: document } }));
  assert.deepEqual(await adminMcpOperationsIn(path, true), [{ variant: 'admin', source: `admin-mcp/${id}`, document }]);
  await writeFile(path, JSON.stringify({ version: 1, operations: { [id]: document.trim() } }));
  await assert.rejects(adminMcpOperationsIn(path, true), /ID does not match/);
});

test('the registry is asked as the owner; a refusal is an error, an outage is unavailable', async (t) => {
  const seen: { authorization?: string; body: string }[] = [];
  const statuses = [200, 401, 503];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      seen.push({ authorization: request.headers.authorization, body });
      const status = statuses.shift() ?? 500;
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(status === 200 ? refused : { error: status === 401 ? 'unauthorized' : 'unavailable' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const registry = new Registry(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, 'owner.signature');
  const request = { kind: 'compose' as const, service: null, publish: true, acceptBreaking: false, variants: { admin: null, public: null }, operations: [] };

  assert.deepEqual(await registry.check(request), refused);
  assert.equal(seen[0].authorization, 'Bearer owner.signature');
  assert.deepEqual(JSON.parse(seen[0].body), request);
  await assert.rejects(registry.check(request), (error: Error) => !(error instanceof RegistryUnavailable) && /HTTP 401/.test(error.message));
  await assert.rejects(registry.check(request), RegistryUnavailable);
  await assert.rejects(new Registry('http://127.0.0.1:1', 'x').live(), RegistryUnavailable);
});

test('several services change at once: their live subgraphs give way to the new ones, a dropped one stays out', () => {
  const live = [{ service: 'files', sdl: 'old' }, { service: 'journal', sdl: 'old' }, { service: 'shares', sdl: 'old' }];
  assert.deepEqual(replaced(live, ['files', 'shares'], [{ service: 'files', sdl: 'new' }]), [
    { service: 'journal', sdl: 'old' },
    { service: 'files', sdl: 'new' },
  ]);
  assert.deepEqual(replaced([], ['media'], [{ service: 'media', sdl: 'new' }]), [{ service: 'media', sdl: 'new' }]);
});
