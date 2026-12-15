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

/** The access token Dex gave each logged-in page, by page. */
const tokens = new WeakMap();

/**
 * Logs in through Dex. For the owner it waits until the admin app shows the account menu; for
 * anyone else the app drops the login (the gateways refuse it), so the token is kept from Dex's
 * answer instead of from the app's storage.
 */
export async function logIn(context, email = env.ADMIN_EMAIL) {
  const admin = await context.newPage();
  await admin.goto(`https://${env.ADMIN_HOST}/`);
  await admin.getByRole('button', { name: 'Log in' }).click();
  await admin.locator('input[name=login]').fill(email);
  await admin.locator('input[name=password]').fill(env.ADMIN_PASSWORD);
  const answer = admin.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.host === env.AUTH_HOST && url.pathname.endsWith('/token') && response.request().method() === 'POST';
  });
  await admin.locator('button[type=submit]').click();
  tokens.set(admin, (await (await answer).json()).access_token);
  if (email === env.ADMIN_EMAIL) await admin.getByRole('button', { name: 'Account' }).waitFor();
  return admin;
}

/** The access token Dex gave the page when it logged in. */
export async function tokenOf(page) {
  const token = tokens.get(page);
  assert.ok(token, 'the page logged in through logIn');
  return token;
}

/** Logs out through the account menu. */
export async function logOut(page) {
  await page.getByRole('button', { name: 'Account' }).click();
  await page.getByRole('menuitem', { name: 'Log out' }).click();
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
