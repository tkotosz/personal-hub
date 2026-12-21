// The files service with the platform, when it runs on this machine (from the
// personal-hub-files repository: `make up` there): the owner's path through the file route
// (login-check, a real Dex login), GraphQL through gateway-admin and the admin app's Files
// screen. Skipped when files is not running.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { env, eventually, logIn, openBrowser, tokenOf } from './helpers.mjs';

const ADMIN = `https://${env.ADMIN_HOST}`;
// Made-up test files only, in a folder of their own.
const FOLDER = 'e2e-check';
// A 1×1 PNG.
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function graphql(context, token, query, variables = {}) {
  const answer = await context.request.post(`${ADMIN}/graphql`, { headers: { authorization: `Bearer ${token}` }, data: { query, variables } });
  return (await answer.json()).data;
}

/** True when the composed admin API has the files service's types. */
async function filesRuns(context, token) {
  return (await graphql(context, token, '{ __type(name: "File") { name } }'))?.__type !== null;
}

test('files: the owner uploads, reads (also a range), lists and deletes through the file route; no token 401, another account 403', async (t) => {
  const context = await openBrowser(t);
  const page = await logIn(context);
  const token = await tokenOf(page);
  // A platform service: it always runs with the platform (docs/architecture.md).
  assert.ok(await filesRuns(context, token), 'files runs with the platform');
  const path = `${FOLDER}/route-${Date.now()}.txt`;
  const content = 'made-up test content for the file route\n';

  assert.equal((await context.request.put(`${ADMIN}/files/${path}`, { data: content })).status(), 401, 'no token');
  const other = await openBrowser(t);
  const otherToken = await tokenOf(await logIn(other, 'someone-else@example.com'));
  assert.equal((await other.request.get(`${ADMIN}/files/${path}`, { headers: { authorization: `Bearer ${otherToken}` } })).status(), 403, 'another account');

  const auth = { authorization: `Bearer ${token}` };
  const put = await context.request.put(`${ADMIN}/files/${path}`, { headers: { ...auth, 'content-type': 'text/plain' }, data: content });
  assert.equal(put.status(), 201);
  const file = await put.json();
  assert.equal(file.path, path);
  assert.equal(file.size, Buffer.byteLength(content));

  const read = await context.request.get(`${ADMIN}/ids/${file.id}`, { headers: auth });
  assert.equal(read.status(), 200);
  assert.equal(await read.text(), content);
  const range = await context.request.get(`${ADMIN}/files/${path}`, { headers: { ...auth, range: 'bytes=0-9' } });
  assert.equal(range.status(), 206);
  assert.equal(await range.text(), content.slice(0, 10));

  // The same file through GraphQL (gateway-admin → files, as the owner).
  const listed = await eventually(async () => (await graphql(context, token, 'query($p: String!) { fileByPath(path: $p) { id folder name } }', { p: path }))?.fileByPath ?? undefined);
  assert.deepEqual(listed, { id: file.id, folder: FOLDER, name: path.split('/').pop() });

  assert.equal((await context.request.delete(`${ADMIN}/files/${path}`, { headers: auth })).status(), 204);
  assert.equal((await context.request.get(`${ADMIN}/files/${path}`, { headers: auth })).status(), 404);
});

test("files: the admin app's Files screen uploads, shows, downloads, deletes and restores", async (t) => {
  const context = await openBrowser(t);
  const admin = await logIn(context);
  const token = await tokenOf(admin);
  // A platform service: it always runs with the platform (docs/architecture.md).
  assert.ok(await filesRuns(context, token), 'files runs with the platform');
  const name = `pixel-${Date.now()}.png`;
  await admin.goto(`${ADMIN}/browse`);
  await admin.getByRole('heading', { name: 'Files', level: 1 }).waitFor();
  await admin.getByText('Local disk', { exact: true }).waitFor();

  await admin.goto(`${ADMIN}/browse?path=${FOLDER}`);
  await admin.getByRole('heading', { name: FOLDER, level: 1 }).waitFor();
  await admin.getByLabel('Files to upload').setInputFiles({ name, mimeType: 'image/png', buffer: PIXEL });
  await admin.getByText(`Uploaded to ${FOLDER}/.`).waitFor();

  const row = admin.locator('button.r', { hasText: name });
  await row.click();
  const opened = admin.getByRole('dialog', { name });
  await opened.getByRole('button', { name: 'Open' }).click();
  await opened.getByRole('img', { name }).waitFor();

  const download = admin.waitForEvent('download');
  await opened.getByRole('button', { name: 'Download' }).click();
  assert.equal((await download).suggestedFilename(), name);

  await opened.getByRole('button', { name: 'Delete' }).click();
  await opened.getByRole('button', { name: 'Really delete' }).click();
  await admin.getByText(`${name} is in the bin.`).waitFor();
  await admin.goto(`${ADMIN}/browse`);
  await admin.getByRole('button', { name: 'Bin', exact: true }).click();
  const bin = admin.getByRole('dialog', { name: 'Bin' });
  await bin.locator('.r', { hasText: name }).getByRole('button', { name: 'Restore' }).click();
  await bin.locator('.r', { hasText: name }).waitFor({ state: 'detached' });

  // A link to the file (as Claude's files_get gives it) opens it after the page loads.
  const id = (await graphql(context, token, 'query($p: String!) { fileByPath(path: $p) { id } }', { p: `${FOLDER}/${name}` }))?.fileByPath?.id;
  assert.ok(id, 'the restored file is back in its folder');
  const linked = await context.newPage();
  await linked.goto(`${ADMIN}/browse?file=${id}`);
  const fromLink = linked.getByRole('dialog', { name });
  await fromLink.getByRole('button', { name: 'Open' }).click();
  await fromLink.getByRole('img', { name }).waitFor();
  await context.request.delete(`${ADMIN}/files/${FOLDER}/${name}`, { headers: { authorization: `Bearer ${token}` } });
});
