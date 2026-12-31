// bin/restart-proxy on a folder of its own, with a stand-in for Docker: the proxy is restarted when one
// of its files is newer than its start, and left alone otherwise. And `make up` and a deploy run it
// before they start the services whose routes may name what is new. Run: node tests/restart-proxy/check.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('../..', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'restart-proxy-'));
const proxy = join(root, 'infra/proxy');
const restarted = join(root, 'restarted');
const started = new Date('2026-05-01T12:00:00.250Z');
const before = new Date('2026-05-01T11:59:00Z');
const after = new Date('2026-05-01T12:01:00Z');

/** Whether the script restarts a proxy that started then; '' for none that runs. */
function restarts(container = 'proxy-1') {
  rmSync(restarted, { force: true });
  const { status, stderr } = spawnSync(join(root, 'bin/restart-proxy'), {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${join(root, 'stand-in')}:${process.env.PATH}`, CONTAINER: container, STARTED: started.toISOString(), RESTARTED: restarted },
  });
  assert.equal(status, 0, stderr);
  return existsSync(restarted);
}
/** Puts a new file in the old one's place, as Git and mkcert do. */
function replace(name, time) {
  const file = join(proxy, name);
  writeFileSync(file + '.new', 'new\n');
  utimesSync(file + '.new', time, time);
  renameSync(file + '.new', file);
}

try {
  for (const folder of ['bin', 'stand-in', 'infra/proxy/certs']) mkdirSync(join(root, folder), { recursive: true });
  cpSync(join(repository, 'bin/restart-proxy'), join(root, 'bin/restart-proxy'));
  writeFileSync(join(root, 'stand-in/docker'), `#!/usr/bin/env sh
case $* in
  'compose ps -q proxy') echo "$CONTAINER" ;;
  'inspect -f {{.State.StartedAt}} proxy-1') echo "$STARTED" ;;
  'compose restart proxy') touch "$RESTARTED" ;;
  *) echo "unexpected: docker $*" >&2; exit 1 ;;
esac
`, { mode: 0o755 });
  const files = ['middlewares.yaml', 'tls.yaml', 'certs/local.pem'];
  for (const name of files) replace(name, before);
  assert.equal(restarts(), false, 'restarted although nothing changed');
  for (const name of files) {
    replace(name, after);
    assert.equal(restarts(), true, `not restarted for a new ${name}`);
    assert.equal(restarts(''), false, 'restarted although none runs');
    replace(name, before);
  }

  // Before everything is started, and in a local platform after the certificate is made.
  const makefile = readFileSync(join(repository, 'Makefile'), 'utf8');
  assert.match(makefile, /^up: setup .*\n(?:\t.*\n)*?\tbin\/restart-proxy\n(?:\t.*\n)*?\tdocker compose up -d --build --wait\n/m);
  assert.match(readFileSync(join(repository, 'bin/server-update'), 'utf8'), /^bin\/restart-proxy\n[^]*?^docker compose up -d --no-build --wait --remove-orphans$/m);

  console.log('Restart proxy check passed: a new file in infra/proxy restarts the running proxy, before the services start.');
} finally {
  rmSync(root, { recursive: true, force: true });
}
