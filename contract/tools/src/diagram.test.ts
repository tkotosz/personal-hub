import assert from 'node:assert/strict';
import { test } from 'node:test';
import { escape, page, wrap } from './diagram.ts';
import { bindingProblems, isPattern, labelProblems, overlaps } from './labels.ts';
import { addressOf, fromComposeConfig, fromInspect, list, platformOf, routesOf } from './platform.ts';

// A made-up platform: the core with a proxy, a gateway, the database, files and its worker; one
// running app (from docker inspect) that reads a folder, consumes an event and uses an outside service.
const core = {
  name: 'hub',
  services: {
    proxy: { image: 'traefik', labels: { 'personal-hub.zone': 'edge', 'personal-hub.description': 'Routing' } },
    'gateway-admin': {
      image: 'gateway',
      labels: {
        'personal-hub.zone': 'gateway',
        'traefik.enable': 'true',
        'traefik.http.routers.api.rule': 'Host(`admin.example.test`) && Path(`/graphql`)',
      },
    },
    'login-check': { image: 'node', labels: { 'personal-hub.zone': 'edge', 'traefik.http.middlewares.login-check.forwardauth.address': 'http://login-check:8080/check' } },
    database: { image: 'postgres', labels: { 'personal-hub.zone': 'infrastructure' } },
    files: {
      image: 'files',
      labels: {
        'personal-hub.subgraph': 'files',
        'personal-hub.subgraph.admin': 'http://files:8080/graphql/admin',
        'personal-hub.events.publishes': 'files.file.*',
        'traefik.enable': 'true',
        'traefik.http.routers.files.rule': 'Host(`admin.example.test`) && (PathPrefix(`/files/`) || PathPrefix(`/ids/`))',
        'traefik.http.routers.files.middlewares': 'login-check@docker',
      },
    },
    'files-worker': { image: 'files' },
    'contract-tools': { image: 'tools', profiles: ['tools'], labels: { 'personal-hub.zone': 'infrastructure' } },
  },
};
const running: Parameters<typeof fromInspect>[0] = [
  {
    Name: '/notes-notes-1',
    Config: {
      Image: 'notes',
      Labels: {
        'com.docker.compose.project': 'notes',
        'com.docker.compose.service': 'notes',
        'personal-hub.subgraph': 'notes',
        'personal-hub.subgraph.admin': 'http://notes:8080/graphql/admin',
        'personal-hub.mcp-tools': 'admin',
        'personal-hub.files.read': 'files-shared',
        'personal-hub.events.consumes': 'files.file.created',
        'personal-hub.external': 'example-cloud',
        'personal-hub.description': 'Notes <with> "quotes"',
      },
    },
  },
  { Name: '/notes-notes-worker-1', Config: { Image: 'notes', Labels: { 'com.docker.compose.project': 'notes', 'com.docker.compose.service': 'notes-worker' } } },
];

const platform = () => platformOf([...fromComposeConfig(core, true), ...fromInspect(running, 'hub')]);

test('lists ignore spaces and empty items', () => {
  assert.deepEqual(list(' a, b ,,c '), ['a', 'b', 'c']);
  assert.deepEqual(list(undefined), []);
});

test('a Traefik rule becomes a short address', () => {
  assert.equal(addressOf('Host(`api.x`) && (Path(`/graphql`) || Path(`/mcp`))'), 'api /graphql /mcp');
  assert.equal(addressOf('Host(`share.x`) && PathRegexp(`^/[a-z]{22}$`)'), 'share /…');
  assert.equal(addressOf('Host(`admin.x`) && PathPrefix(`/files/`)'), 'admin /files/…');
  assert.equal(addressOf('Host(`admin.x`) && PathPrefix(`/.well-known/oauth-protected-resource`)'), 'admin /.well-known/…');
});

test('routes name the container they go to and the forward-auth check, each once', () => {
  const routes = routesOf([...fromComposeConfig(core, true), ...fromComposeConfig(core, true)]);
  assert.deepEqual(routes, [
    { address: 'admin /files/… /ids/…', target: 'files', checkedBy: 'login-check' },
    { address: 'admin /graphql', target: 'gateway-admin' },
  ]);
});

test('services come from personal-hub.subgraph, parts from personal-hub.zone, tools are left out', () => {
  const p = platform();
  assert.deepEqual(p.parts.map((part) => part.name), ['database', 'gateway-admin', 'login-check', 'proxy']);
  assert.deepEqual(
    p.services.map((s) => [s.name, s.platform, s.worker]),
    [
      ['files', true, true],
      ['notes', false, true],
    ],
  );
  const notes = p.services.find((s) => s.name === 'notes');
  assert.deepEqual([notes?.reads, notes?.consumes, notes?.external, notes?.tools], [['files-shared'], ['files.file.created'], ['example-cloud'], ['admin']]);
  assert.deepEqual(p.problems, []);
});

test('an unknown zone is reported, not drawn', () => {
  const p = platformOf(fromComposeConfig({ name: 'hub', services: { x: { labels: { 'personal-hub.zone': 'roof' } } } }, true));
  assert.equal(p.parts.length, 0);
  assert.match(p.problems[0] ?? '', /roof/);
});

test('label checks: own event types, patterns and ids', () => {
  assert.deepEqual(labelProblems('files', { 'personal-hub.events.publishes': 'files.file.*', 'personal-hub.external': 'google-drive' }), []);
  assert.equal(labelProblems('files', { 'personal-hub.events.publishes': 'hello.greeting.created' }).length, 1);
  assert.equal(labelProblems('files', { 'personal-hub.events.consumes': 'not a pattern' }).length, 1);
  assert.equal(labelProblems('files', { 'personal-hub.external': 'Google Drive' }).length, 1);
  assert.ok(isPattern('*.*.published'));
  assert.ok(!isPattern('files'));
});

test("consume labels are compared with the broker's bindings both ways", () => {
  const bindings = [
    { source_name: 'events', destination_name: 'notes', destination_kind: 'queue', routing_key: 'files.file.created' },
    { source_name: 'events', destination_name: 'notes.slow', destination_kind: 'queue', routing_key: 'files.file.deleted' },
    { source_name: '', destination_name: 'notes', destination_kind: 'queue', routing_key: 'notes' },
    { source_name: 'events', destination_name: 'other', destination_kind: 'queue', routing_key: 'x.y.z' },
  ];
  assert.deepEqual(bindingProblems('notes', ['files.file.created', 'files.file.deleted'], bindings), []);
  const problems = bindingProblems('notes', ['files.file.created', 'files.file.moved'], bindings);
  assert.equal(problems.length, 2);
  assert.match(problems.join(' '), /files\.file\.moved/);
  assert.match(problems.join(' '), /files\.file\.deleted/);
});

test('a published pattern overlaps a binding pattern word by word', () => {
  assert.ok(overlaps('files.file.*', 'files.file.created'));
  assert.ok(overlaps('files.file.created', '*.*.created'));
  assert.ok(overlaps('files.#', 'files.file.created'));
  assert.ok(!overlaps('files.file.*', 'hello.greeting.created'));
  assert.ok(!overlaps('files.file', 'files.file.created'));
});

test('text wraps by words', () => {
  assert.deepEqual(wrap('one two three four', 9), ['one two', 'three', 'four']);
});

test('the page draws every service, escapes label text and loads nothing from outside', () => {
  const html = page(platform(), 'a test', '2026-12-14 00:00 UTC');
  assert.match(html, /<svg viewBox=/);
  assert.match(html, />notes</);
  assert.match(html, /Notes &lt;with&gt; &quot;quotes&quot;/);
  assert.doesNotMatch(html, /<with>/);
  assert.match(html, /reads files-shared/);
  assert.match(html, /files\.file\.created/);
  assert.match(html, /example-cloud/);
  assert.doesNotMatch(html, /<script|https?:\/\/(?!files:|notes:)/);
  assert.equal(escape(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
});
