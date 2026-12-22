// login-check: the door for the routes that need the login and are not GraphQL (the file
// route). The fixture subgraph has such a route (`/fixture-files/…`) and answers with the
// Authorization and x-hub-client headers it received, so the check sees what a service behind the door gets.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { env, eventually, logIn, openBrowser, tokenOf } from './helpers.mjs';

const ROUTE = `https://${env.ADMIN_HOST}/fixture-files/echo`;

test('a route behind login-check: no token 401, another account 403, the owner gets through as the owner', async (t) => {
  const context = await openBrowser(t);
  // Every request claims to be another client: a name from outside must not get through.
  const ask = (token) => context.request.get(ROUTE, {
    headers: { 'x-hub-client': 'claude', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  });

  assert.equal((await eventually(async () => {
    const answer = await ask(null);
    return answer.status() === 404 ? undefined : answer; // the route appears once the fixture runs
  })).status(), 401);
  assert.equal((await ask('not-a-token')).status(), 401);

  const owner = await tokenOf(await logIn(context));
  const answer = await ask(owner);
  assert.equal(answer.status(), 200);
  // The service behind it sees the owner's token, never the login token, and the client login-check names.
  assert.deepEqual(await answer.json(), { authorization: `Bearer ${env.OWNER_TOKEN}`, client: 'admin-app' });

  const otherContext = await openBrowser(t);
  const other = await tokenOf(await logIn(otherContext, 'someone-else@example.com'));
  assert.equal((await ask(other)).status(), 403);
});
