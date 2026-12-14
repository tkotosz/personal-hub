import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectCatalog, fileProblems } from './connections.ts';

const strava = `
uses:
  strava:
    scopes: [activity:read_all]
providers:
  strava:
    name: Strava
    kind: oauth2
    authorize_url: https://www.strava.com/oauth/authorize
    token_url: https://www.strava.com/oauth/token
`;

test('the files become the providers, who define them, and the needs', () => {
  const catalog = collectCatalog([
    { service: 'activities', text: strava },
    { service: 'wornways', text: 'uses:\n  strava:\n    scopes: [read]\n' },
  ]);
  assert.deepEqual(Object.keys(catalog.providers), ['strava']);
  assert.deepEqual(catalog.providers.strava?.definedBy, ['activities']);
  assert.deepEqual(catalog.needs, { activities: { strava: { scopes: ['activity:read_all'] } }, wornways: { strava: { scopes: ['read'] } } });
  assert.deepEqual(catalog.problems, []);
});

test('the same definition from two services is one provider; different ones are left out', () => {
  const same = collectCatalog([{ service: 'a', text: strava }, { service: 'b', text: strava }]);
  assert.deepEqual(same.providers.strava?.definedBy, ['a', 'b']);

  const other = strava.replace('https://www.strava.com/oauth/token', 'https://elsewhere.example/token');
  const differ = collectCatalog([{ service: 'a', text: strava }, { service: 'b', text: other }, { service: 'c', text: strava }]);
  assert.equal(differ.providers.strava, undefined);
  assert.match(differ.problems[0] ?? '', /strava: a and b define it differently/);
});

test('a file that is no connections.yaml adds a problem and nothing else', () => {
  assert.deepEqual(fileProblems('x', 'uses: [strava]'), ['x: uses is not a map of providers']);
  assert.match(fileProblems('x', 'providers:\n  Bad Key: {kind: oauth2}')[0] ?? '', /a provider key is a-z/);
  assert.match(fileProblems('x', 'providers:\n  p: {kind: magic}')[0] ?? '', /kind oauth2 or fields/);
  assert.deepEqual(collectCatalog([{ service: 'x', text: ': not yaml: [' }]).providers, {});
});
