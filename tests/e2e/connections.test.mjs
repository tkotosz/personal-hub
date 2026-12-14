// connections, a platform service (contract/connections.md), with the platform and the fixture's
// stand-in provider: the fixture's connections.yaml collected, the client entered (which
// confirms the definition), a connection made, connected with the stand-in's code (the login
// page itself is the provider's, which a browser on this machine cannot reach: the callback's
// state and code are sent as the admin app's callback page sends them), granted, and the
// fixture getting its token from connections with its own SERVICE_TOKEN. No secret is ever in the
// status. The connection is deleted at the end.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { env, logIn, openBrowser, tokenOf } from './helpers.mjs';

const ADMIN = `https://${env.ADMIN_HOST}`;

async function graphql(context, token, query, variables = {}) {
  const answer = await context.request.post(`${ADMIN}/graphql`, { headers: { authorization: `Bearer ${token}` }, data: { query, variables } });
  const body = await answer.json();
  assert.equal(body.errors, undefined, JSON.stringify(body.errors));
  return body.data;
}

test('connections: a stand-in provider connected, granted, and its token handed to the fixture', async (t) => {
  const context = await openBrowser(t);
  const token = await tokenOf(await logIn(context));
  const provider = async () => (await graphql(context, token, '{ connectionsStatus { providers { key state needs { service scopes credentialId } } problems } }'))
    .connectionsStatus.providers.find((p) => p.key === 'fixture-provider');

  const offered = await provider();
  assert.ok(offered, 'the fixture\'s connections.yaml is collected');
  assert.deepEqual(offered.needs, [{ service: 'fixture', scopes: ['read'], credentialId: null }]);

  const client = await graphql(context, token, 'mutation { setProviderClient(input: {provider: "fixture-provider", clientId: "fixture-client", clientSecret: "fixture-secret"}) { provider { state } userErrors { code } } }');
  assert.deepEqual(client.setProviderClient, { provider: { state: 'READY' }, userErrors: [] });

  const created = await graphql(context, token, 'mutation($n: String!) { createCredential(input: {provider: "fixture-provider", name: $n, scopes: ["read"]}) { credential { id status } userErrors { code } } }', { n: `e2e ${Date.now()}` });
  const id = created.createCredential.credential.id;
  assert.equal(created.createCredential.credential.status, 'NOT_CONNECTED');
  try {
    const started = await graphql(context, token, 'mutation($id: ID!) { connectCredential(id: $id) { authorizeUrl userErrors { code } } }', { id });
    const address = new URL(started.connectCredential.authorizeUrl);
    assert.equal(address.origin + address.pathname, 'http://fixture-subgraph:4000/oauth/authorize');
    assert.equal(address.searchParams.get('redirect_uri'), `${ADMIN}/connections/callback`);
    assert.equal(address.searchParams.get('client_id'), 'fixture-client');
    assert.equal(address.searchParams.get('prompt'), 'consent');

    const done = await graphql(context, token, 'mutation($s: String!) { completeCredentialConnect(input: {state: $s, code: "fixture-code"}) { credential { status account grantedScopes } userErrors { code } } }', { s: address.searchParams.get('state') });
    assert.deepEqual(done.completeCredentialConnect.credential, { status: 'CONNECTED', account: 'Fixture account', grantedScopes: ['read'] });
    const again = await graphql(context, token, 'mutation($s: String!) { completeCredentialConnect(input: {state: $s, code: "fixture-code"}) { userErrors { code } } }', { s: address.searchParams.get('state') });
    assert.deepEqual(again.completeCredentialConnect.userErrors, [{ code: 'CONNECT_EXPIRED' }], 'a state works once');

    const before = JSON.parse((await graphql(context, token, '{ fixtureCredential(provider: "fixture-provider") }')).fixtureCredential);
    assert.deepEqual(before, { status: 409, body: { error: 'not_granted' } });

    const granted = await graphql(context, token, 'mutation($id: ID!) { grantCredential(input: {id: $id, service: "fixture"}) { credential { grants { service missingScopes } } userErrors { code } } }', { id });
    assert.deepEqual(granted.grantCredential.credential.grants, [{ service: 'fixture', missingScopes: [] }]);

    const issued = JSON.parse((await graphql(context, token, '{ fixtureCredential(provider: "fixture-provider") }')).fixtureCredential);
    assert.equal(issued.status, 200);
    assert.equal(issued.body.kind, 'oauth2');
    assert.match(issued.body.accessToken, /^fixture-access-\d+$/);

    const status = JSON.stringify(await graphql(context, token, '{ connectionsStatus { providers { key definition clientId } credentials { id name status account } } }'));
    for (const secret of ['fixture-secret', issued.body.accessToken, 'fixture-refresh']) {
      assert.ok(!status.includes(secret), `the status never shows ${secret}`);
    }
    assert.equal((await provider()).needs[0].credentialId, id);
  } finally {
    await graphql(context, token, 'mutation($id: ID!) { deleteCredential(id: $id) { deletedId } }', { id });
  }
});
