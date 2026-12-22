// hello with the platform, when it runs on this machine (`make up service=hello`): a greeting
// created and published with the private API is in the public API, its events are on the broker, and
// one trace goes from the gateway through hello to the broker. Skipped when hello is not running.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { env, eventually, logIn, openBrowser, tokenOf } from './helpers.mjs';

/** One operation on the private API (gateway-admin) with the token. */
async function admin(context, token, query, variables = {}, headers = {}) {
  const answer = await context.request.post(`https://${env.ADMIN_HOST}/graphql`, {
    headers: { authorization: `Bearer ${token}`, ...headers },
    data: { query, variables },
  });
  const body = await answer.json();
  assert.equal(body.errors, undefined, JSON.stringify(body.errors));
  return body.data;
}

/** A queue of its own bound to the events exchange, read through the broker's management API. */
async function eventQueue(t, routingKey) {
  const authorization = `Basic ${Buffer.from(`${env.MESSAGE_BROKER_USER}:${env.MESSAGE_BROKER_PASSWORD}`).toString('base64')}`;
  const name = `hello-e2e-${Date.now()}`;
  const call = (method, path, body) =>
    fetch(`http://127.0.0.1:15672/api${path}`, { method, headers: { authorization, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  assert.ok((await call('PUT', `/queues/%2f/${name}`, { durable: true })).ok, 'queue created');
  t.after(() => call('DELETE', `/queues/%2f/${name}`));
  assert.ok((await call('POST', `/bindings/%2f/e/events/q/${name}`, { routing_key: routingKey })).ok, 'queue bound');
  return async () => {
    const messages = await call('POST', `/queues/%2f/${name}/get`, { count: 50, ackmode: 'ack_requeue_false', encoding: 'auto' });
    return (await messages.json()).map((message) => JSON.parse(message.payload));
  };
}

/** The names of the services and spans in a trace, read from Tempo through the local Grafana. */
async function readTrace(context, traceId) {
  const answer = await context.request.get(`https://${env.GRAFANA_HOST}/api/datasources/proxy/uid/tempo/api/traces/${traceId}`, { headers: { accept: 'application/json' } });
  if (!answer.ok()) return { services: [], spans: [] };
  const batches = JSON.parse(await answer.text()).batches ?? [];
  const services = batches.flatMap((b) => b.resource.attributes.filter((a) => a.key === 'service.name').map((a) => a.value.stringValue));
  const spans = batches.flatMap((b) => (b.scopeSpans ?? []).flatMap((s) => s.spans.map((span) => span.name)));
  return { services: [...new Set(services)], spans };
}

test('hello: a greeting created and published through the API is public, announced and traced', async (t) => {
  const context = await openBrowser(t);
  const token = await tokenOf(await logIn(context));
  const { greeting } = await admin(context, token, '{ greeting: __type(name: "Greeting") { name } }');
  if (greeting === null) return t.skip('hello is not running');
  const newEvents = await eventQueue(t, 'hello.#');

  const message = `Hello from the end-to-end check (${Date.now()})`;
  const created = await admin(context, token, 'mutation($m: String!) { createGreeting(input: { message: $m }) { greeting { id } userErrors { code } } }', { m: message });
  assert.deepEqual(created.createGreeting.userErrors, []);
  const id = created.createGreeting.greeting.id;
  t.after(() => admin(context, token, 'mutation($id: ID!) { deleteGreeting(id: $id) { userErrors { code } } }', { id }).catch(() => {}));

  // A W3C traceparent starts the trace that is looked for below.
  const traceId = randomBytes(16).toString('hex');
  const published = await admin(context, token, 'mutation($id: ID!) { publishGreeting(id: $id) { greeting { publishedAt } userErrors { code } } }', { id }, {
    traceparent: `00-${traceId}-${randomBytes(8).toString('hex')}-01`,
  });
  assert.deepEqual(published.publishGreeting.userErrors, []);

  // Locally the public API also accepts query text.
  const answer = await context.request.post(`https://${env.API_HOST}/graphql`, { data: { query: '{ publicGreetings(first: 50) { nodes { id message } } }' } });
  const { data } = await answer.json();
  assert.ok(data.publicGreetings.nodes.some((g) => g.id === id && g.message === message), 'in the public read model');

  const types = [];
  await eventually(async () => {
    types.push(...(await newEvents()).filter((event) => event.subject === id).map((event) => event.type));
    return types.includes('hello.greeting.published') || undefined;
  });
  assert.deepEqual(types, ['hello.greeting.created', 'hello.greeting.published']);

  const announced = 'publish hello.greeting.published';
  let trace = { services: [], spans: [] };
  await eventually(async () => {
    trace = await readTrace(context, traceId);
    return (trace.services.includes('gateway-admin') && trace.spans.includes(announced)) || undefined;
  }, 30_000);
  assert.ok(trace.services.includes('gateway-admin') && trace.services.includes('hello'), `trace ${traceId} has ${trace.services.join(', ')}`);
  assert.ok(trace.spans.includes(announced), `trace ${traceId} has the broker publish span`);
});
