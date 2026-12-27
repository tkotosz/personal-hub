// The shares service with the platform, when it runs on this machine with files (from the
// personal-hub-shares and personal-hub-files repositories: `make up` there): a public link made
// through GraphQL, and the admin app's Public link and Shares screen.
// Each link is fetched without a login, then revoked, then gives 404. Skipped when shares or
// files is not running.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { env, eventually, logIn, openBrowser, tokenOf } from './helpers.mjs';

const ADMIN = `https://${env.ADMIN_HOST}`;
// Made-up test files only, in a folder of their own.
const FOLDER = 'e2e-check';
const CONTENT = 'made-up test content for a public link\n';

async function graphql(context, token, query, variables = {}) {
  const answer = await context.request.post(`${ADMIN}/graphql`, { headers: { authorization: `Bearer ${token}` }, data: { query, variables } });
  return (await answer.json()).data;
}

/** True when the composed admin API has the shares and files services' types. */
async function sharesRun(context, token) {
  const data = await graphql(context, token, '{ share: __type(name: "Share") { name } file: __type(name: "File") { name } }');
  return data?.share !== null && data?.file !== null;
}

/** Uploads a made-up file through the file route; returns its JSON. */
async function upload(context, token, name, content = CONTENT, type = 'text/plain') {
  const put = await context.request.put(`${ADMIN}/files/${FOLDER}/${name}`, {
    headers: { authorization: `Bearer ${token}`, 'content-type': type },
    data: content,
  });
  assert.equal(put.status(), 201);
  return put.json();
}

/** A request to a public link without any login (a fresh browser context: no cookies, no token). */
async function fetchPublic(t, url, headers = {}) {
  const anonymous = await openBrowser(t);
  return anonymous.request.get(url, { headers });
}

test('shares: a public link through GraphQL works without a login (also a range) until revoked, then 404', async (t) => {
  const context = await openBrowser(t);
  const token = await tokenOf(await logIn(context));
  // A platform service: it always runs with the platform (docs/architecture.md).
  assert.ok(await sharesRun(context, token), 'shares runs with the platform');
  const file = await upload(context, token, `share-${Date.now()}.txt`);
  const created = await eventually(async () => {
    const data = await graphql(context, token, 'mutation($f: ID!) { createShare(input: { fileId: $f, expiresInDays: 7 }) { share { id url createdBy expiresAt active } userErrors { message } } }', { f: file.id });
    return data?.createShare ?? undefined;
  });
  assert.deepEqual(created.userErrors, []);
  const share = created.share;
  assert.match(share.url, new RegExp(`^https://${env.SHARE_HOST}/[A-Za-z0-9_-]{22}$`));
  assert.equal(share.createdBy, 'owner');
  assert.equal(share.active, true);

  const full = await fetchPublic(t, share.url);
  assert.equal(full.status(), 200);
  assert.equal(await full.text(), CONTENT);
  assert.match(full.headers()['x-robots-tag'] ?? '', /noindex/);
  assert.match(full.headers()['content-disposition'] ?? '', /share-\d+\.txt/);
  // A request from inside the file (a video player seeking): no view counted.
  const range = await fetchPublic(t, share.url, { range: 'bytes=8-15' });
  assert.equal(range.status(), 206);
  assert.equal(await range.text(), CONTENT.slice(8, 16));

  const listed = await graphql(context, token, 'query($f: ID!) { shares(fileId: $f) { nodes { id views } } }', { f: file.id });
  assert.equal(listed.shares.nodes.find((node) => node.id === share.id)?.views, 1, 'one view: a request from inside the file does not count');

  const revoked = await graphql(context, token, 'mutation($id: ID!) { revokeShare(id: $id) { share { active revokedAt } userErrors { message } } }', { id: share.id });
  assert.equal(revoked.revokeShare.share.active, false);
  assert.equal((await fetchPublic(t, share.url)).status(), 404, 'a revoked link');
  assert.equal((await fetchPublic(t, `https://${env.SHARE_HOST}/${'A'.repeat(22)}`)).status(), 404, 'an unknown link');
  assert.equal((await fetchPublic(t, `https://${env.SHARE_HOST}/`)).status(), 404, 'nothing else is served on the share address');

  await context.request.delete(`${ADMIN}/files/${file.path}`, { headers: { authorization: `Bearer ${token}` } });
});

test('shares: an HTML file downloads, or opens as a page when its link is made one, and the link moves to a new version', async (t) => {
  const context = await openBrowser(t);
  const token = await tokenOf(await logIn(context));
  assert.ok(await sharesRun(context, token), 'shares runs with the platform');
  // The page's script says that it ran, and tries to embed the login server and the admin app.
  const html = (text) => `<!doctype html><meta charset="utf-8"><title>Made-up page</title><p>${text}</p><p id="script"></p>
    <iframe src="https://${env.AUTH_HOST}/dex/device"></iframe><iframe src="${ADMIN}/"></iframe>
    <script>document.getElementById('script').textContent = 'The script ran'</script>`;
  const stamp = Date.now();
  const first = await upload(context, token, `page-${stamp}.html`, html('First version'), 'text/html');
  const second = await upload(context, token, `page-${stamp}-2.html`, html('Second version'), 'text/html');
  const create = (asPage) =>
    graphql(context, token, 'mutation($f: ID!, $p: Boolean) { createShare(input: { fileId: $f, expiresInDays: 1, asPage: $p }) { share { id url } userErrors { message } } }', { f: first.id, p: asPage });

  const download = (await create(false)).createShare.share;
  const downloaded = await fetchPublic(t, download.url);
  assert.match(downloaded.headers()['content-disposition'] ?? '', /^attachment/);
  assert.match(downloaded.headers()['content-security-policy'] ?? '', /sandbox/);

  const link = (await create(true)).createShare.share;
  const visitor = await (await openBrowser(t)).newPage();
  await visitor.goto(link.url);
  await visitor.getByText('First version').waitFor();
  await visitor.getByText('The script ran').waitFor();
  for (const address of [`https://${env.AUTH_HOST}/dex/device`, `${ADMIN}/`]) {
    const headers = (await visitor.request.get(address)).headers();
    assert.equal(headers['x-frame-options'], 'DENY', address);
    assert.match(headers['content-security-policy'] ?? '', /frame-ancestors 'none'/, address);
  }
  assert.equal(await visitor.frameLocator('iframe').first().getByText('Enter User Code').count(), 0, 'the login server is not shown in a frame');

  const moved = await graphql(context, token, 'mutation($id: ID!, $f: ID!) { updateShare(id: $id, fileId: $f) { share { url } userErrors { message } } }', { id: link.id, f: second.id });
  assert.deepEqual(moved.updateShare, { share: { url: link.url }, userErrors: [] });
  await visitor.reload();
  await visitor.getByText('Second version').waitFor();

  for (const { id } of [download, link]) await graphql(context, token, 'mutation($id: ID!) { revokeShare(id: $id) { userErrors { message } } }', { id });
  for (const file of [first, second]) await context.request.delete(`${ADMIN}/files/${file.path}`, { headers: { authorization: `Bearer ${token}` } });
});

test("shares: an opened file's Public link makes a link; the Shares screen shows and revokes it", async (t) => {
  const context = await openBrowser(t);
  const admin = await logIn(context);
  const token = await tokenOf(admin);
  // A platform service: it always runs with the platform (docs/architecture.md).
  assert.ok(await sharesRun(context, token), 'shares runs with the platform');
  const name = `screen-${Date.now()}.txt`;
  const file = await upload(context, token, name);

  await admin.goto(`${ADMIN}/browse?path=${FOLDER}`);
  await admin.locator('button.r', { hasText: name }).click();
  const opened = admin.getByRole('dialog', { name });
  await opened.getByRole('button', { name: 'A link for 30 days' }).click();
  const link = opened.getByLabel('The public link');
  await link.waitFor();
  const url = await link.inputValue();
  const fetched = await fetchPublic(t, url);
  assert.equal(fetched.status(), 200);
  assert.equal(await fetched.text(), CONTENT);

  await admin.goto(`${ADMIN}/shares`);
  await admin.getByRole('heading', { name: 'Shares', level: 1 }).waitFor();
  const shareRow = admin.locator('button.r', { hasText: name }).first();
  await shareRow.getByText('by owner').waitFor();
  await shareRow.click();
  const share = admin.getByRole('dialog', { name });
  await share.getByText('active', { exact: true }).waitFor();
  assert.equal(await share.getByLabel('The public link').inputValue(), url);
  await share.getByRole('button', { name: 'Revoke' }).click();
  await share.getByRole('button', { name: 'Really revoke' }).click();
  await admin.getByText(`The link to ${name} no longer works.`).waitFor();
  await admin.getByRole('group', { name: 'Links' }).getByRole('button', { name: 'All' }).click();
  await admin.locator('button.r', { hasText: name }).first().getByText('revoked', { exact: true }).waitFor();
  assert.equal((await fetchPublic(t, url)).status(), 404);

  await context.request.delete(`${ADMIN}/files/${file.path}`, { headers: { authorization: `Bearer ${token}` } });
});
