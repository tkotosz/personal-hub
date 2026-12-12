// Shared steps for the end-to-end tests.
import assert from 'node:assert/strict';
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

export async function logIn(context, email = env.ADMIN_EMAIL) {
  const admin = await context.newPage();
  await admin.goto(`https://${env.ADMIN_HOST}/`);
  await admin.getByRole('button', { name: 'Log in' }).click();
  await admin.locator('input[name=login]').fill(email);
  await admin.locator('input[name=password]').fill(env.ADMIN_PASSWORD);
  await admin.locator('button[type=submit]').click();
  await admin.getByRole('button', { name: 'Log out' }).waitFor();
  return admin;
}

/** The access token the admin app stored after logging in. */
export async function tokenOf(page) {
  const stored = await page.evaluate(() => Object.entries(localStorage).find(([key]) => key.startsWith('oidc.user:'))?.[1]);
  return JSON.parse(stored).access_token;
}

/**
 * Polls `ask` until it returns something other than undefined; the gateways pick up a newly
 * composed schema within 10 seconds, so a test right after composing waits for it.
 */
export async function eventually(ask, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await ask();
    if (value !== undefined || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}
