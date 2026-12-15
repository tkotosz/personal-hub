// The files service with the platform, when it runs on this machine (from the
// personal-hub-files repository: `make up` there): the owner's path through the file route
// (login-check, a real Dex login), GraphQL through gateway-admin, the admin app's Files screen,
// and Claude's files tools through gateway-mcp. Skipped when files is not running.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { env, eventually, logIn, openBrowser, tokenOf } from './helpers.mjs';
import { connect } from './mcp-client.mjs';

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

test("files: Claude's tools list a file and point to the admin app for its bytes", async (t) => {
  const context = await openBrowser(t);
  const page = await logIn(context);
  const token = await tokenOf(page);
  // A platform service: it always runs with the platform (docs/architecture.md).
  assert.ok(await filesRuns(context, token), 'files runs with the platform');
  const path = `${FOLDER}/tools-${Date.now()}.txt`;
  const put = await context.request.put(`${ADMIN}/files/${path}`, { headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' }, data: 'made-up\n' });
  const file = await put.json();

  // A browser without a Dex session, so the MCP login shows Dex's password page.
  const client = await connect(await openBrowser(t), env.ADMIN_EMAIL);
  t.after(() => client.close());
  const { tools } = await client.listTools();
  const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool]));
  for (const name of ['files_list', 'files_get', 'files_upload_link', 'files_delete', 'files_restore', 'files_check_drive']) assert.ok(byName[name], `${name} is offered`);
  assert.match(byName.files_get.description, new RegExp(`${ADMIN}/browse\\?file=<id>`), 'the link names the admin app');
  assert.equal(byName.files_list.annotations?.readOnlyHint, true);
  assert.equal(byName.files_delete.annotations?.destructiveHint, true);
  // On the local stand-in there is no Drive to check: the tool answers that nothing changed.
  const checked = JSON.parse((await client.callTool({ name: 'files_check_drive', arguments: {} })).content[0].text);
  assert.deepEqual(checked.scanDrive.userErrors, []);

  const listed = JSON.parse((await client.callTool({ name: 'files_list', arguments: { folder: FOLDER, first: 50 } })).content[0].text);
  assert.ok(listed.files.nodes.some((node) => node.id === file.id), 'files_list finds the file');
  const got = JSON.parse((await client.callTool({ name: 'files_get', arguments: { id: file.id } })).content[0].text);
  assert.equal(got.file.path, path);
  const deleted = JSON.parse((await client.callTool({ name: 'files_delete', arguments: { id: file.id } })).content[0].text);
  assert.ok(deleted.deleteFile.file.deletedAt, 'files_delete deletes');
  const restored = JSON.parse((await client.callTool({ name: 'files_restore', arguments: { id: file.id } })).content[0].text);
  assert.equal(restored.restoreFile.file.deletedAt, null);
  await client.callTool({ name: 'files_delete', arguments: { id: file.id } });
});

test("files: a file from a chat goes into inbox/ through a one-use upload URL, and Claude's files_move files it away", async (t) => {
  const context = await openBrowser(t);
  const client = await connect(context, env.ADMIN_EMAIL);
  t.after(() => client.close());
  const call = async (name, args) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
  const name = `chat-${Date.now()}.png`;

  const made = await call('files_upload_url', { name, mediaType: 'image/png' });
  assert.deepEqual(made.createUploadUrl.userErrors, []);
  const { url, path } = made.createUploadUrl.upload;
  assert.equal(path, `inbox/${name}`);
  assert.ok(url.startsWith(`https://${env.API_HOST}/uploads/`), url);

  // What Claude's sandbox does: a plain PUT, no login; the media type from the URL.
  const put = await context.request.put(url, { data: PIXEL });
  assert.equal(put.status(), 201, await put.text());
  const file = await put.json();
  assert.equal(file.path, path);
  assert.equal(file.mediaType, 'image/png');
  assert.equal(file.size, PIXEL.length);
  // One use.
  assert.equal((await context.request.put(url, { data: PIXEL })).status(), 401);
  // The upload route is PUT on /uploads/ only: nothing else of files is on the API address.
  assert.equal((await context.request.get(url)).status(), 404);
  assert.equal((await context.request.put(`https://${env.API_HOST}/files/inbox/${name}`, { data: PIXEL })).status(), 404);

  const moved = await call('files_move', { id: file.id, to: `${FOLDER}/from-chat/${name}` });
  assert.deepEqual(moved.moveFile, { file: { id: file.id, path: `${FOLDER}/from-chat/${name}`, updatedAt: moved.moveFile.file.updatedAt }, userErrors: [] });
  await call('files_delete', { id: file.id });
});
