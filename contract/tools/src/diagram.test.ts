import assert from 'node:assert/strict';
import { test } from 'node:test';
import { badgesOf, conventions, escape, eventLinks, fit, isCollecting, isEveryEvent, layout, page, scriptJson, wrap } from './diagram.ts';
import { bindingProblems, isPattern, labelProblems, overlaps } from './labels.ts';
import { addressOf, fromComposeConfig, fromInspect, list, platformOf, routesOf, type Service } from './platform.ts';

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

test('a service with the profile apps is an app, also in the core composition', () => {
  const labels = { 'personal-hub.subgraph': 'notes' };
  const { services } = platformOf(fromComposeConfig({ name: 'hub', services: { notes: { labels, profiles: ['apps', 'notes'] }, 'notes-worker': { profiles: ['apps', 'notes'] } } }, true));
  assert.deepEqual(services.map(({ name, platform: isPlatform, worker }) => ({ name, isPlatform, worker })), [{ name: 'notes', isPlatform: false, worker: true }]);
});

test('lists ignore spaces and empty items', () => {
  assert.deepEqual(list(' a, b ,,c '), ['a', 'b', 'c']);
  assert.deepEqual(list(undefined), []);
});

test('a Traefik rule becomes a short address', () => {
  assert.equal(addressOf('Host(`api.x`) && (Path(`/graphql`) || Path(`/mcp`))'), 'api /graphql /mcp');
  assert.equal(addressOf('Host(`share.x`) && PathRegexp(`^/[a-z]{22}$`)'), 'share /…');
  assert.equal(addressOf('Host(`admin.x`) && PathPrefix(`/files/`)'), 'admin /files/…');
  assert.equal(addressOf('Host(`admin.x`) && PathPrefix(`/.well-known/oauth-protected-resource`)'), 'admin /.well-known/…');
  assert.equal(addressOf('Host(`site.x`) && !Path(`/health`) && !Path(`/metrics`)'), 'site');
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
  assert.deepEqual(labelProblems('files', { 'personal-hub.events.consumes': '#' }), []);
  assert.equal(labelProblems('files', { 'personal-hub.events.publishes': '#' }).length, 1);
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

test('text wraps by words and is cut with … after the last line that fits', () => {
  assert.deepEqual(fit('one two three four five six seven eight nine ten', 91, 2), ['one two three', 'four five …']);
  assert.deepEqual(fit('short', 200, 2), ['short']);
});

// Made-up services for the event links: a collector (index), its senders, one listening to
// every event (rules), and a direct link (files to notes).
const service = (name: string, publishes: string[], consumes: string[] = []): Service => ({
  name, platform: false, description: '', admin: true, public: false, tools: [], reads: [], writes: [], publishes, consumes, external: [], worker: false, migrate: false,
});
const index = service('index', ['index.rebuild.requested'], ['*.document.updated']);
const files = service('files', ['files.file.*', 'files.document.updated'], ['index.rebuild.requested']);
const notes = service('notes', ['notes.document.updated'], ['files.file.created', 'index.rebuild.requested']);
const rules = service('rules', ['rules.run.finished'], ['*.*.*']);
const all = [index, files, notes, rules];

test('patterns: every event, or one kind of event from every service', () => {
  assert.ok(isEveryEvent('*.*.*'));
  assert.ok(isEveryEvent('#'));
  assert.ok(!isEveryEvent('*.document.updated'));
  assert.ok(isCollecting('*.document.updated'));
  assert.ok(!isCollecting('*.*.*'));
  assert.ok(!isCollecting('files.file.created'));
});

test("event links: a collector's convention both ways, every event, and direct links", () => {
  const links = eventLinks(all);
  const of = (from: string, to: string) => links.filter((l) => l.from === from && l.to === to).map((l) => l.convention ?? 'direct');
  assert.deepEqual(of('files', 'index'), ['index']);
  assert.deepEqual(of('index', 'notes'), ['index'], "the collector's own requests back to its senders");
  assert.deepEqual(of('files', 'notes'), ['direct']);
  assert.deepEqual(of('notes', 'rules'), ['*']);
  assert.deepEqual(of('rules', 'notes'), []);
  assert.deepEqual(conventions(all, links), [{ collector: 'index', patterns: ['*.document.updated'], senders: ['files', 'notes'] }]);
});

test('badges: the conventions a service takes part in, every event, its own route', () => {
  const links = eventLinks(all);
  const collectors = conventions(all, links);
  const routes = [{ address: 'api /hooks/…', target: 'notes' }];
  assert.deepEqual(badgesOf(index, collectors, routes).map((b) => b.text), ['index']);
  assert.deepEqual(badgesOf(notes, collectors, routes).map((b) => b.text), ['index', 'own route']);
  assert.deepEqual(badgesOf(rules, collectors, routes).map((b) => b.text), ['all events']);
});

test('layout: services in rows of five with a rail under each row; routes ordered by the door they go to', () => {
  const many = Array.from({ length: 7 }, (_, i) => service(`app${i}`, [`app${i}.thing.done`]));
  const drawn = layout({ parts: platform().parts, services: many, routes: [{ address: 'x /…', target: 'app6' }, ...platform().routes], problems: [] });
  const railOf = (name: string) => drawn.rails.get(name);
  assert.equal(railOf('app0'), railOf('app4'));
  assert.ok((railOf('app5') ?? 0) > (railOf('app4') ?? 0));
  assert.equal(drawn.boxes.get('app5')?.x, drawn.boxes.get('app0')?.x);
  for (const s of many) assert.ok(drawn.boxes.has(s.name), s.name);
  assert.deepEqual(drawn.routes.map((r) => r.target), ['gateway-admin', 'files', 'app6']);
});

test('the page draws every service, escapes label text and loads nothing from outside', () => {
  const html = page(platform(), 'a test', '2026-12-14 00:00 UTC');
  assert.match(html, /<svg id="drawing"/);
  assert.match(html, />notes</);
  assert.match(html, /Notes &lt;with&gt; &quot;quotes&quot;/);
  assert.doesNotMatch(html, /<with>/);
  assert.match(html, /reads files-shared/);
  assert.match(html, /files\.file\.created/);
  assert.match(html, /example-cloud/);
  // Its own inline script only: nothing loaded, no address outside the platform.
  assert.doesNotMatch(html, /<script[^>]*\ssrc=|<link|<img|@import/);
  // (the SVG namespace is a name, not an address anything is loaded from)
  assert.doesNotMatch(html, /https?:\/\/(?!files:|notes:|www\.w3\.org\/2000\/svg)/);
  assert.equal(escape(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
});

test("the page's data cannot end its script element early", () => {
  assert.equal(scriptJson({ d: '</script><b>' }), '{"d":"\\u003c/script>\\u003cb>"}');
});
