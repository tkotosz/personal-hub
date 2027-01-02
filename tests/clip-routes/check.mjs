// The routes of clips and of shared plans (services/trips.yaml) in a real proxy, with a stand-in for trips: a player's many small
// requests pass, one visitor can't hold more than a few whole clips, nothing else is open beside them, and the pictures
// have their own limits. The proxy gets the labels of the service file itself. Two containers on Docker's default
// bridge, so no network of its own; it never touches the local platform. Run: node tests/clip-routes/check.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { Agent, get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('../..', import.meta.url));
const SHARE = 'share.example';
const SITE = 'site.example';
const AT_ONCE = 6;
const name = 'hub-clip-routes-check-' + process.pid;
const folder = mkdtempSync(join(tmpdir(), 'clip-routes-'));
chmodSync(folder, 0o755);

const docker = (...args) => execFileSync('docker', args, {
  cwd: repository,
  encoding: 'utf8',
  env: { ...process.env, TRIPS_VERSION: '1', SHARE_HOST: SHARE, SITE_HOST: SITE, DOMAIN: 'example' },
}).trim();

/** The routes and limits of trips' labels, as a file for the proxy: `a.b.c: d` is `{ a: { b: { c: d } } }`. */
function routes() {
  const labels = JSON.parse(docker('compose', '-f', 'services/trips.yaml', '--profile', 'trips', 'config', '--no-consistency', '--format', 'json')).services.trips.labels;
  const file = {};
  for (const [label, value] of Object.entries(labels)) {
    const keys = label.split('.');
    if (keys[0] !== 'traefik' || keys[1] !== 'http' || keys[2] === 'services') continue;
    const last = keys.pop();
    const at = keys.slice(1).reduce((into, key) => (into[key] ??= {}), file);
    at[last] = last === 'middlewares' ? value.split(',') : value.replaceAll('$$', '$');
  }
  for (const router of Object.values(file.http.routers)) router.service = 'trips';
  file.http.services = { trips: { loadBalancer: { servers: [{ url: 'http://127.0.0.1:8081' }] } } };
  return file;
}

// a connection for each request, as many as are asked for
const agent = new Agent({ maxSockets: Infinity });
let port;
/** The answer once it began; nothing of it is read. */
const ask = (host, path, headers = {}) => new Promise((resolve, reject) => {
  get({ host: '127.0.0.1', port, path, agent, headers: { host, ...headers } }, resolve).on('error', reject);
});
const status = async (...request) => {
  const response = await ask(...request);
  response.destroy();
  return response.statusCode;
};
async function until(what, isSo) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await isSo().catch(() => false)) return;
    await sleep(200);
  }
  throw new Error(`Never: ${what}`);
}

const photo = '0123456789abcdef'.repeat(2);
const trip = '/trip/' + 'a'.repeat(22);
const clips = [[SHARE, `${trip}/photos/${photo}/clip`], [SITE, `/pictures/${photo}/clip`]];
const part = { range: 'bytes=0-524287' };

try {
  cpSync(join(repository, 'infra/proxy/middlewares.yaml'), join(folder, 'middlewares.yaml'));
  writeFileSync(join(folder, 'routes.yaml'), JSON.stringify(routes()));
  docker('run', '-d', '--name', name, '-p', '127.0.0.1::8080', '-v', `${folder}:/etc/traefik/dynamic:ro`,
    'traefik:v3.8.1', '--entrypoints.web.address=:8080', '--providers.file.directory=/etc/traefik/dynamic');
  docker('run', '-d', '--name', `${name}-service`, '--network', `container:${name}`,
    '-v', `${join(repository, 'tests/clip-routes/service.mjs')}:/service.mjs:ro`, 'node:26.15.0-alpine', 'node', '/service.mjs');
  port = docker('port', name, '8080').split(':').pop();
  await until('the proxy answers', async () => (await status(SITE, `/pictures/${photo}/small`)) === 200);
  const open = () => Number(docker('exec', `${name}-service`, 'wget', '-qO-', 'http://127.0.0.1:8081/open'));

  // Only the exact addresses, each on its own host.
  for (const [host, path] of clips) {
    assert.equal(await status(host, path, part), 200, path);
    const other = host === SITE ? SHARE : SITE;
    for (const [at, wrong] of [[other, path], [host, path + '/'], [host, path + 's'], [host, path.replace(photo, 'abc')], [host, '/open']]) {
      assert.equal(await status(at, wrong, part), 404, `${at}${wrong} is open`);
    }
  }
  assert.equal(await status(SHARE, `${trip}/photos/${photo}`), 200);
  assert.equal(await status(SHARE, `${trip}/data`), 200);
  // what is planned for a trip
  for (const path of [`${trip}/sights`, `${trip}/files/${photo}`]) {
    assert.equal(await status(SHARE, path), 200, path);
    for (const [at, wrong] of [[SITE, path], [SHARE, path + '/'], [SHARE, path + 's']]) {
      assert.equal(await status(at, wrong), 404, `${at}${wrong} is open`);
    }
  }
  assert.equal(await status(SHARE, `${trip}/files`), 404);

  for (const [host, path] of clips) {
    // A player: 250 parts without a pause, four at once. The limit of the pictures would refuse some.
    const played = [];
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (played.length < 250) played.push(await status(host, path, part));
    }));
    assert.deepEqual([...new Set(played)], [200], `a player was refused at ${host}`);

    // A visitor who asks for 40 whole clips and reads none: a few are held, the others refused, and the pictures come.
    await sleep(2_000);
    const held = await Promise.all(Array.from({ length: 40 }, () => ask(host, path)));
    const taken = held.filter((response) => response.statusCode === 200).length;
    assert.deepEqual([taken, open()], [AT_ONCE, AT_ONCE], `whole clips held at ${host}`);
    const refused = held.find((response) => response.statusCode === 429);
    assert.equal(refused?.headers['x-robots-tag'], host === SITE ? 'noindex' : undefined, `noindex of a refusal at ${host}`);
    assert.equal(await status(SITE, `/pictures/${photo}/small`), 200);
    held.forEach((response) => response.destroy());
    await until('the clips are let go', async () => open() === 0);
    await until('the next one is answered', async () => (await status(host, path, part)) === 200);
  }

  console.log('Clip routes check passed: a player gets its many parts, one visitor holds a few whole clips at most, and only the exact addresses are open.');
} catch (error) {
  try { console.error(docker('logs', name)); } catch { /* nothing to show */ }
  throw error;
} finally {
  agent.destroy();
  try { docker('rm', '-f', `${name}-service`, name); } catch { /* not started */ }
  rmSync(folder, { recursive: true, force: true });
}
