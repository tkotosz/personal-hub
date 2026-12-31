// The owner's public site with the platform, when it runs on this machine (make up service=site): its pages, the
// public API on its address, and what must not be reachable there. All of it without a login. Skipped when the
// site is not running.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { env, eventually, openBrowser } from './helpers.mjs';

const SITE = `https://${env.SITE_HOST}`;

test('the site: a page of its own, the public API and the pictures on its address, nothing meant for the hub', async (t) => {
  const context = await openBrowser(t);
  const home = await context.request.get(`${SITE}/`);
  if (home.status() === 404) {
    t.skip('the site is not running on this machine (make up service=site)');
    return;
  }
  assert.equal(home.status(), 200);
  assert.match(home.headers()['content-type'] ?? '', /text\/html/);
  assert.equal((await context.request.get(`${SITE}/no-such-page`)).status(), 404);

  // The fixture's public field through the site's /graphql: the same gateway as api.<domain>.
  const data = await eventually(async () => {
    const answer = await context.request.post(`${SITE}/graphql`, { data: { query: '{ fixturePublic }' } });
    return (await answer.json()).data ?? undefined;
  });
  assert.deepEqual(data, { fixturePublic: 'public answer' });

  // Not the site's to give: the hub's own questions, the services' own addresses, a picture that is none.
  for (const path of ['/health', '/metrics', '/graphql/public', '/graphql/admin', '/mcp', `/pictures/${'0'.repeat(32)}/small`]) {
    assert.equal((await context.request.get(`${SITE}${path}`)).status(), 404, path);
  }
});
