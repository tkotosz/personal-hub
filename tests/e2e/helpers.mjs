// Shared steps for the end-to-end tests.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';

export const env = process.env;

/** A browser for one test. The test fails if any page reports a Content-Security-Policy violation. */
export async function openBrowser(t) {
  const browser = await chromium.launch();
  // The local certificates come from mkcert; trusting its CA in this container is not worth it.
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1200, height: 900 } });
  const violations = [];
  context.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) violations.push(`${message.location().url}: ${message.text()}`);
  });
  t.after(async () => {
    await browser.close();
    assert.deepEqual(violations, [], 'Content-Security-Policy violations');
  });
  return context;
}

export async function logIn(context) {
  const admin = await context.newPage();
  await admin.goto(`https://${env.ADMIN_HOST}/`);
  await admin.getByRole('button', { name: 'Log in' }).click();
  await admin.locator('input[name=login]').fill(env.ADMIN_EMAIL);
  await admin.locator('input[name=password]').fill(env.ADMIN_PASSWORD);
  await admin.locator('button[type=submit]').click();
  await admin.getByRole('button', { name: 'Log out' }).waitFor();
  return admin;
}

export async function waitFor(timeoutMs, check) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`not true within ${timeoutMs / 1000}s`);
}

/** Runs a registered public operation (by its file name) through gateway-public, without login. */
export async function publicOperation(context, name, variables = {}) {
  const text = readFileSync(`/operations/${name}.graphql`);
  const documentId = `sha256:${createHash('sha256').update(text).digest('hex')}`;
  const response = await context.request.post(`https://${env.API_HOST}/graphql`, { data: { documentId, variables } });
  return { status: response.status(), body: await response.json() };
}

/** A durable queue bound to the events exchange, read through the broker's management API. */
export async function eventQueue(t, routingKey) {
  const api = 'http://127.0.0.1:15672/api';
  const authorization = `Basic ${Buffer.from(`${env.MESSAGE_BROKER_USER}:${env.MESSAGE_BROKER_PASSWORD}`).toString('base64')}`;
  const name = `e2e-${Date.now()}`;
  const call = (method, path, body) =>
    fetch(`${api}${path}`, { method, headers: { authorization, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  assert.ok((await call('PUT', `/queues/%2f/${name}`, { durable: true })).ok, 'queue created');
  assert.ok((await call('POST', `/bindings/%2f/e/events/q/${name}`, { routing_key: routingKey })).ok, 'queue bound');
  t.after(() => call('DELETE', `/queues/%2f/${name}`));
  return {
    /** The CloudEvents in the queue so far (taken off the queue). */
    async take() {
      const response = await call('POST', `/queues/%2f/${name}/get`, { count: 50, ackmode: 'ack_requeue_false', encoding: 'auto' });
      return (await response.json()).map((message) => JSON.parse(message.payload));
    },
  };
}

/** The service names and span names in a trace, read from Tempo through Grafana. */
export async function readTrace(context, traceId) {
  const response = await context.request.get(`https://${env.GRAFANA_HOST}/api/datasources/proxy/uid/tempo/api/traces/${traceId}`, {
    headers: { accept: 'application/json' },
  });
  if (!response.ok()) return { services: [], spans: [] };
  const batches = JSON.parse(await response.text()).batches ?? [];
  const services = batches.flatMap((b) => b.resource.attributes.filter((a) => a.key === 'service.name').map((a) => a.value.stringValue));
  const spans = batches.flatMap((b) => (b.scopeSpans ?? []).flatMap((s) => s.spans.map((span) => span.name)));
  return { services: [...new Set(services)], spans };
}
