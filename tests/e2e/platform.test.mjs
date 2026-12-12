// personal-hub's end-to-end check: login, tabs and logout in the admin app, and the gateways,
// against a tiny fixture subgraph (tests/fixture-subgraph) instead of a real service. The
// admin app's greetings screens are checked too when hello is running on this machine.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { env, eventually, logIn, openBrowser, tokenOf } from './helpers.mjs';

test('the private API needs a login and serves the composed services; services have no route from outside', async (t) => {
  const context = await openBrowser(t);
  const query = { query: '{ fixtureAdmin }' };
  assert.equal((await context.request.post(`https://${env.ADMIN_HOST}/graphql`, { data: query })).status(), 401);

  const page = await logIn(context);
  const token = await tokenOf(page);
  const data = await eventually(async () => {
    const answer = await context.request.post(`https://${env.ADMIN_HOST}/graphql`, { headers: { authorization: `Bearer ${token}` }, data: query });
    return (await answer.json()).data ?? undefined;
  });
  assert.deepEqual(data, { fixtureAdmin: 'admin answer' });

  // The gateway calls the services as the owner (contract/files.md), never with the login token.
  const caller = await context.request.post(`https://${env.ADMIN_HOST}/graphql`, { headers: { authorization: `Bearer ${token}` }, data: { query: '{ fixtureCaller }' } });
  assert.deepEqual((await caller.json()).data, { fixtureCaller: `Bearer ${env.OWNER_TOKEN}` });

  // Any other path on the admin address is the app's own page, never a service.
  const other = await context.request.post(`https://${env.ADMIN_HOST}/graphql/admin`, { data: query });
  assert.match(other.headers()['content-type'] ?? '', /text\/html/);
  assert.equal((await context.request.post(`https://${env.API_HOST}/graphql/admin`, { data: query })).status(), 404);
});

test('the public API answers without a login (locally also query text)', async (t) => {
  const context = await openBrowser(t);
  const data = await eventually(async () => {
    const answer = await context.request.post(`https://${env.API_HOST}/graphql`, { data: { query: '{ fixturePublic }' } });
    return (await answer.json()).data ?? undefined;
  });
  assert.deepEqual(data, { fixturePublic: 'public answer' });
});

test('tabs share one login; logging out in one tab logs out all, and ends the session', async (t) => {
  const context = await openBrowser(t);
  const first = await logIn(context);

  // A second tab uses the tokens the first one stored: logged in without asking Dex at all.
  const second = await context.newPage();
  const askedDex = [];
  second.on('request', (request) => {
    if (new URL(request.url()).host === env.AUTH_HOST) askedDex.push(request.url());
  });
  await second.goto(`https://${env.ADMIN_HOST}/`);
  await second.getByRole('button', { name: 'Log out' }).waitFor();
  assert.deepEqual(askedDex, [], 'the second tab did not need Dex');

  // Logging out in the first tab logs out the second one too, and ends the Dex session:
  // a new tab then offers "Log in" instead of logging in silently.
  await first.getByRole('button', { name: 'Log out' }).click();
  await first.getByRole('button', { name: 'Log in' }).waitFor();
  await second.getByRole('button', { name: 'Log in' }).waitFor();
  const third = await context.newPage();
  await third.goto(`https://${env.ADMIN_HOST}/`);
  await third.getByRole('button', { name: 'Log in' }).waitFor();
});

test('without stored tokens, a new tab logs in silently through the Dex session', async (t) => {
  const context = await openBrowser(t);
  const first = await logIn(context);
  // Forget the stored tokens, as when they have run out; the Dex session remains.
  await first.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('oidc.user:')).forEach((k) => localStorage.removeItem(k)));
  const second = await context.newPage();
  await second.goto(`https://${env.ADMIN_HOST}/`);
  await second.getByRole('button', { name: 'Log out' }).waitFor();
  assert.equal(await second.locator('input[name=password]').count(), 0);
});

/** True when the composed admin schema has hello's types (hello runs on this machine). */
async function helloRuns(context, page) {
  const answer = await context.request.post(`https://${env.ADMIN_HOST}/graphql`, {
    headers: { authorization: `Bearer ${await tokenOf(page)}` },
    data: { query: '{ __type(name: "Greeting") { name } }' },
  });
  return (await answer.json()).data?.__type !== null;
}

test("the admin app's greetings screen: create, publish, delete, restore", async (t) => {
  const context = await openBrowser(t);
  const admin = await logIn(context);
  if (!(await helloRuns(context, admin))) {
    t.skip('hello is not running on this machine (start it from the personal-hub-hello repository)');
    return;
  }
  const message = `Hello, world (e2e ${Date.now()})`;
  await admin.getByLabel('New greeting').fill(message);
  await admin.getByRole('button', { name: 'Add' }).click();
  const row = admin.locator('li', { hasText: message });
  await row.getByText('Draft').waitFor();
  await row.getByRole('button', { name: 'Publish' }).click();
  await row.getByText('Published').waitFor();

  await row.getByRole('button', { name: 'Delete' }).click();
  await row.getByRole('button', { name: 'Really delete' }).click();
  await admin.getByRole('heading', { name: 'Recently deleted' }).waitFor();
  await admin.locator('li', { hasText: message }).getByRole('button', { name: 'Restore' }).click();
  await admin.locator('li', { hasText: message }).getByText('Draft').waitFor();
});
