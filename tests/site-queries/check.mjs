// bin/site-queries on a copy of the folder it writes to, with a stand-in for Docker whose images are
// folders here: a version's queries come in under their names, those they replace stay for one version,
// and --check sees one that is missing or different. Run: node tests/site-queries/check.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = mkdtempSync(join(tmpdir(), 'site-queries-'));
const operations = join(root, 'platform/gateways/public/operations');

/** An image of the site: its version and its queries by name; null: it has no folder for them. */
function image(version, queries) {
  const folder = join(root, 'images', version, 'app');
  mkdirSync(queries === null ? folder : join(folder, 'operations'), { recursive: true });
  for (const [name, text] of Object.entries(queries ?? {})) writeFileSync(join(folder, 'operations', name + '.graphql'), text);
}
function run(...args) {
  const { status, stdout, stderr } = spawnSync(join(root, 'bin/site-queries'), args, {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${join(root, 'stand-in')}:${process.env.PATH}`, IMAGES: join(root, 'images') },
  });
  return { status, said: stdout + stderr };
}
/** The site's files in the folder, by name. */
const here = () => Object.fromEntries(
  readdirSync(operations).filter((name) => name.startsWith('site-')).sort().map((name) => [name, readFileSync(join(operations, name), 'utf8')]),
);
const wanted = (version) => writeFileSync(join(root, 'versions.env'), version === null ? 'TRIPS_VERSION=1.0.0\n' : `SITE_VERSION=${version}\nTRIPS_VERSION=1.0.0\n`);

try {
  mkdirSync(operations, { recursive: true });
  mkdirSync(join(root, 'stand-in'));
  mkdirSync(join(root, 'bin'));
  cpSync(fileURLToPath(new URL('../../bin/site-queries', import.meta.url)), join(root, 'bin/site-queries'));
  // `docker create <image>` prints the version as the container's id, `docker cp -q <id>:<path> <to>` copies.
  writeFileSync(join(root, 'stand-in/docker'), `#!/usr/bin/env sh
set -eu
case $1 in
  create) [ -d "$IMAGES/\${2#tkotosz/personal-hub-site:}" ] || { echo "no such image: $2" >&2; exit 1; }; echo "\${2#*:}" ;;
  cp) cp -R "$IMAGES/\${3%%:*}\${3#*:}" "$4" ;;
  rm) ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(operations, 'README.md'), 'keeps the folder\n');
  writeFileSync(join(operations, 'walks.graphql'), 'query Walks { walks }\n');
  image('1.0.0', { home: 'query Home { a }\n', trip: 'query Trip { a }\n', old: 'query Old { a }\n' });
  image('1.1.0', { home: 'query Home { a b }\n', trip: 'query Trip { a }\n' });
  image('1.2.0', { home: 'query Home { a b }\n', trip: 'query Trip { a c }\n' });
  image('2.0.0', null);
  image('2.1.0', {});
  image('2.2.0', { 'home.before': 'query Home { a }\n' });

  // No version of the site: nothing to look for.
  wanted(null);
  assert.equal(run('--check').status, 0);

  // The first version, and the check before and after.
  wanted('1.0.0');
  const missing = run('--check');
  assert.equal(missing.status, 1);
  assert.match(missing.said, /site-home\.graphql is not the query of site 1\.0\.0/);
  assert.equal(run('1.0.0').status, 0);
  assert.deepEqual(here(), { 'site-home.graphql': 'query Home { a }\n', 'site-old.graphql': 'query Old { a }\n', 'site-trip.graphql': 'query Trip { a }\n' });
  assert.equal(run('--check').status, 0);

  // The next one: a query that changed and one that is gone stay, one that is the same is there once.
  wanted('1.1.0');
  assert.equal(run('--check').status, 1);
  const second = {
    'site-home.before.graphql': 'query Home { a }\n',
    'site-home.graphql': 'query Home { a b }\n',
    'site-old.before.graphql': 'query Old { a }\n',
    'site-trip.graphql': 'query Trip { a }\n',
  };
  assert.equal(run('1.1.0').status, 0);
  assert.deepEqual(here(), second);
  assert.equal(run('--check').status, 0);
  // Again for the same version: those of the version before are not lost.
  assert.equal(run('1.1.0').status, 0);
  assert.deepEqual(here(), second);

  // The one after: only what it replaces stays.
  assert.equal(run('1.2.0').status, 0);
  assert.deepEqual(here(), {
    'site-home.graphql': 'query Home { a b }\n',
    'site-trip.before.graphql': 'query Trip { a }\n',
    'site-trip.graphql': 'query Trip { a c }\n',
  });

  // An image that is not there or not right changes nothing.
  const before = here();
  for (const version of ['9.9.9', '2.0.0', '2.1.0', '2.2.0']) assert.notEqual(run(version).status, 0, `${version} was taken`);
  for (const args of [[], ['--unknown']]) assert.equal(run(...args).status, 2);
  assert.deepEqual(here(), before);
  // Files that are not the site's are never touched.
  assert.deepEqual(readdirSync(operations).filter((name) => !name.startsWith('site-')).sort(), ['README.md', 'walks.graphql']);

  console.log("Site queries check passed: a version's queries come in, those they replace stay for one version, and --check sees what is missing or different.");
} finally {
  rmSync(root, { recursive: true, force: true });
}
