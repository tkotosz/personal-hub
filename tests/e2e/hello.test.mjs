// The platform's acceptance check: log in to the admin app, create and publish a greeting,
// find its events on the broker, read it through the public gateway, and find one trace
// that covers the whole path.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { env, eventQueue, logIn, openBrowser, publicOperation, readTrace, waitFor } from './helpers.mjs';

test('a greeting published in the admin is public, announced and traced', async (t) => {
  const context = await openBrowser(t);
  const events = await eventQueue(t, 'hello.#');
  const admin = await logIn(context);
  await admin.getByRole('heading', { name: 'Greetings', level: 1 }).waitFor();

  const message = `Hello, world (e2e ${Date.now()})`;
  await admin.getByLabel('New greeting').fill(message);
  await admin.getByRole('button', { name: 'Add' }).click();
  const row = admin.locator('li', { hasText: message });
  await row.getByText('Draft').waitFor();

  // The admin app starts the trace: remember the traceparent of the publish request.
  const publishRequest = admin.waitForRequest((r) => r.url().endsWith('/graphql') && (r.postData() ?? '').includes('PublishGreeting'));
  await row.getByRole('button', { name: 'Publish' }).click();
  const traceId = (await publishRequest).headers().traceparent.split('-')[1];
  await row.getByText('Published').waitFor();

  // Public, without login, through a registered query. (Locally gateway-public also accepts
  // query text; production accepts registered queries only, checked after each deploy.)
  const published = await publicOperation(context, 'PublishedGreetings', { first: 50 });
  assert.ok(published.body.data.publicGreetings.nodes.some((g) => g.message === message), 'in the public read model');

  // Announced on the broker: created, then published, for this greeting.
  let types = [];
  await waitFor(15_000, async () => {
    const id = published.body.data.publicGreetings.nodes.find((g) => g.message === message).id;
    types.push(...(await events.take()).filter((e) => e.subject === id).map((e) => e.type));
    return types.includes('hello.greeting.published');
  });
  assert.deepEqual(types, ['hello.greeting.created', 'hello.greeting.published']);

  // One trace: gateway-admin, hello, and the worker sending the event to the broker.
  let trace = { services: [], spans: [] };
  await waitFor(30_000, async () => {
    trace = await readTrace(context, traceId);
    // Services send spans in batches, so the parts arrive at different times.
    return trace.services.includes('gateway-admin') && trace.spans.includes('publish hello.greeting.published');
  }).catch((error) => t.diagnostic(String(error)));
  assert.deepEqual(['gateway-admin', 'hello'].filter((s) => !trace.services.includes(s)), [], `trace ${traceId} has ${trace.services.join(', ')}`);
  assert.ok(trace.spans.includes('publish hello.greeting.published'), `trace ${traceId} has the broker publish span`);
});

test('a deleted greeting can be restored', async (t) => {
  const context = await openBrowser(t);
  const admin = await logIn(context);
  const message = `Delete me (e2e ${Date.now()})`;
  await admin.getByLabel('New greeting').fill(message);
  await admin.getByRole('button', { name: 'Add' }).click();
  const row = admin.locator('li', { hasText: message });
  await row.getByRole('button', { name: 'Delete' }).click();
  await row.getByRole('button', { name: 'Really delete' }).click();

  await admin.getByRole('heading', { name: 'Recently deleted' }).waitFor();
  await admin.locator('li', { hasText: message }).getByRole('button', { name: 'Restore' }).click();
  await admin.locator('li', { hasText: message }).getByText('Draft').waitFor();
});

test('the private API needs a login, and services have no route from outside', async (t) => {
  const context = await openBrowser(t);
  const query = { query: '{ greetings(first: 1) { totalCount } }' };
  assert.equal((await context.request.post(`https://${env.ADMIN_HOST}/graphql`, { data: query })).status(), 401);
  // Any other path on the admin address is the app's own page, never a service.
  const other = await context.request.post(`https://${env.ADMIN_HOST}/graphql/admin`, { data: query });
  assert.match(other.headers()['content-type'] ?? '', /text\/html/);
  assert.equal((await context.request.post(`https://${env.API_HOST}/graphql/admin`, { data: query })).status(), 404);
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
