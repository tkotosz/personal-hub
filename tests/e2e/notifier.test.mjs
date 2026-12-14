// The notifier, a platform service (contract/notifications.md), with the platform: its public key
// for the admin app, a test notification with no device ending as NO_DEVICE, and one to a device
// whose push service can't be reached failing for that device, the device's endpoint (a
// capability URL) never in an answer. The worker delivers within seconds. Made-up subscriptions
// only; the device is removed at the end.
import assert from 'node:assert/strict';
import { createECDH, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { env, eventually, logIn, openBrowser, tokenOf } from './helpers.mjs';

const ADMIN = `https://${env.ADMIN_HOST}`;

async function graphql(context, token, query, variables = {}) {
  const answer = await context.request.post(`${ADMIN}/graphql`, { headers: { authorization: `Bearer ${token}` }, data: { query, variables } });
  return (await answer.json()).data;
}

/** The test notification's status and deliveries, once the worker has looked at it (not QUEUED any more, or tried once). */
async function delivered(context, token, id, done) {
  return eventually(async () => {
    const data = await graphql(context, token, 'query($id: ID!) { notification(id: $id) { status reason deliveries { status error device { name } } } }', { id });
    return data?.notification && done(data.notification) ? data.notification : undefined;
  }, 30_000);
}

test('notifier: the public key, a test with no device, and a device whose push service is unreachable', async (t) => {
  const context = await openBrowser(t);
  const token = await tokenOf(await logIn(context));
  const key = await graphql(context, token, '{ pushPublicKey notificationSettings { timeZone } }');
  // A platform service: it always runs with the platform (docs/architecture.md).
  assert.match(key?.pushPublicKey ?? '', /^[A-Za-z0-9_-]{87}$/, 'the VAPID public key: 65 bytes, base64url');

  const devices = await graphql(context, token, '{ pushDevices(first: 100) { nodes { id } } }');
  if (devices.pushDevices.nodes.length === 0) {
    const test1 = await graphql(context, token, 'mutation { sendTestNotification { notification { id status } userErrors { code } } }');
    assert.deepEqual(test1.sendTestNotification.userErrors, []);
    const ended = await delivered(context, token, test1.sendTestNotification.notification.id, (n) => n.status !== 'QUEUED');
    assert.equal(ended?.status, 'NO_DEVICE');
  }

  const secret = `e2e-capability-${Date.now()}`;
  const registered = await graphql(context, token, 'mutation($i: RegisterPushDeviceInput!) { registerPushDevice(input: $i) { pushDevice { id name } userErrors { code } } }', {
    i: {
      // nothing listens there: the push service can't be reached
      endpoint: `https://127.0.0.1:9/push/${secret}`,
      // a subscription's keys, made here as a browser makes them: an uncompressed P-256 point, 16 random bytes
      p256dh: createECDH('prime256v1').generateKeys().toString('base64url'),
      auth: randomBytes(16).toString('base64url'),
      name: 'e2e device',
    },
  });
  assert.deepEqual(registered.registerPushDevice.userErrors, []);
  const device = registered.registerPushDevice.pushDevice;
  try {
    const sent = await graphql(context, token, 'mutation($d: ID) { sendTestNotification(deviceId: $d) { notification { id } userErrors { code } } }', { d: device.id });
    const tried = await delivered(context, token, sent.sendTestNotification.notification.id, (n) => n.deliveries.length > 0);
    assert.equal(tried?.deliveries[0].status, 'FAILED');
    assert.equal(tried.deliveries[0].device.name, 'e2e device');
    assert.ok(!JSON.stringify(tried).includes(secret), 'the endpoint is never answered');
  } finally {
    const removed = await graphql(context, token, 'mutation($id: ID!) { unregisterPushDevice(id: $id) { userErrors { code } } }', { id: device.id });
    assert.deepEqual(removed.unregisterPushDevice.userErrors, []);
  }
});
