// The wornways service with the platform, when it runs on this machine (from the
// personal-hub-wornways repository: `make up` there, with files running too): a made-up ride goes
// into the shared activities folder through the hub's files, the library takes it in, a short
// small highlight is rendered on the server and plays through the file route; the Videos screen;
// Claude's wornways tools. Skipped when wornways is not running.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { env, eventually, logIn, openBrowser, tokenOf } from './helpers.mjs';
import { connect } from './mcp-client.mjs';

const ADMIN = `https://${env.ADMIN_HOST}`;
const DAY = '2025-05-10';

/** A made-up ride: a wobbly loop of about 8 km on DAY, as GPX. */
function madeUpRide() {
  const start = Date.parse(`${DAY}T06:00:00Z`);
  const lat = 39.57;
  const lon = 2.65;
  const seconds = 1150;
  const radius = 8000 / (2 * Math.PI);
  const points = [];
  for (let t = 0; t <= seconds; t += 2) {
    const angle = (2 * Math.PI * t) / seconds;
    const wobble = 1 + 0.15 * Math.sin(angle * 7);
    const pLat = lat + (radius * wobble * Math.sin(angle)) / 111_320;
    const pLon = lon + (radius * wobble * (1 - Math.cos(angle))) / (111_320 * Math.cos((lat * Math.PI) / 180));
    points.push(`<trkpt lat="${pLat.toFixed(6)}" lon="${pLon.toFixed(6)}"><time>${new Date(start + t * 1000).toISOString()}</time></trkpt>`);
  }
  return `<?xml version="1.0"?><gpx version="1.1" creator="e2e" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Made-up e2e ride</name><type>cycling</type><trkseg>${points.join('')}</trkseg></trk></gpx>`;
}

async function graphql(context, token, query, variables = {}) {
  const answer = await context.request.post(`${ADMIN}/graphql`, { headers: { authorization: `Bearer ${token}` }, data: { query, variables } });
  const body = await answer.json();
  assert.equal(body.errors, undefined, JSON.stringify(body.errors));
  return body.data;
}

/** True when the composed admin API has the wornways service's and files' types. */
async function wornwaysRuns(context, token) {
  const data = await graphql(context, token, '{ video: __type(name: "Video") { name } file: __type(name: "File") { name } }');
  return data.video !== null && data.file !== null;
}

test("wornways: a made-up ride through files, a server render that plays through the file route, the Videos screen, Claude's tools", async (t) => {
  const context = await openBrowser(t);
  const page = await logIn(context);
  const token = await tokenOf(page);
  if (!(await wornwaysRuns(context, token))) {
    t.skip('wornways (and files) are not running on this machine (start them from their repositories)');
    return;
  }
  const auth = { authorization: `Bearer ${token}` };

  // The owner (or the activities service) puts an activity file in the shared folder.
  const path = `activities/e2e-wornways/ride-${Date.now()}.gpx`;
  const put = await context.request.put(`${ADMIN}/files/${path}`, { headers: { ...auth, 'content-type': 'application/gpx+xml' }, data: madeUpRide() });
  assert.equal(put.status(), 201);
  try {
    await checkRenderScreenAndTools(t, context, page, token, auth);
  } finally {
    await context.request.delete(`${ADMIN}/files/${path}`, { headers: auth });
  }
});

async function checkRenderScreenAndTools(t, context, page, token, auth) {

  // The library takes it in on a sync, then a short, small highlight of that day.
  await graphql(context, token, 'mutation { syncLibrary { userErrors { message } } }');
  const requested = await eventually(async () => {
    const data = await graphql(
      context,
      token,
      `mutation ($day: String!) { renderVideo(input: { preset: "highlight", from: $day, to: $day, durationSeconds: 5, size: "360x640", title: "e2e highlight" }) {
        render { id state } userErrors { code message } } }`,
      { day: DAY },
    );
    return data.renderVideo.render ?? undefined;
  }, 60_000);
  const done = await eventually(async () => {
    const data = await graphql(context, token, 'query ($id: ID!) { render(id: $id) { state error video { id file { id mediaType size } } } }', { id: requested.id });
    assert.notEqual(data.render.state, 'FAILED', data.render.error);
    return data.render.state === 'DONE' ? data.render : undefined;
  }, 180_000);
  assert.equal(done.video.file.mediaType, 'video/mp4');
  const bytes = await (await context.request.get(`${ADMIN}/ids/${done.video.file.id}`, { headers: auth })).body();
  assert.equal(bytes.subarray(4, 8).toString('latin1'), 'ftyp', 'an MP4 file');

  // The Videos screen shows the library, and the opened video plays.
  await page.goto(`${ADMIN}/videos`);
  await page.getByRole('heading', { name: 'Videos', level: 1 }).waitFor();
  await page.locator('.status-line').getByText('Library', { exact: true }).waitFor();
  await page.goto(`${ADMIN}/videos?video=${encodeURIComponent(done.video.id)}`);
  await page.getByRole('heading', { name: 'e2e highlight', level: 1 }).waitFor();
  await page.getByRole('button', { name: 'Play' }).click();
  await page.locator('video').waitFor();

  // Claude's tools, from a browser without a Dex session.
  const client = await connect(await openBrowser(t), env.ADMIN_EMAIL);
  t.after(() => client.close());
  const { tools } = await client.listTools();
  const names = tools.map((tool) => tool.name).filter((n) => n.startsWith('wornways_')).sort();
  assert.deepEqual(names, [
    'wornways_delete_video',
    'wornways_list_videos',
    'wornways_render',
    'wornways_render_settings',
    'wornways_render_status',
    'wornways_restore_video',
  ]);
  assert.equal(tools.find((tool) => tool.name === 'wornways_list_videos').annotations?.readOnlyHint, true);
  assert.equal(tools.find((tool) => tool.name === 'wornways_delete_video').annotations?.destructiveHint, true);
  assert.ok(tools.find((tool) => tool.name === 'wornways_render_status').description.includes(`${ADMIN}/videos?video=`));

  const call = async (name, args = {}) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
  const listed = await call('wornways_list_videos', { first: 50 });
  assert.ok(listed.videos.nodes.some((video) => video.id === done.video.id));
  const status = await call('wornways_render_status', { id: requested.id });
  assert.equal(status.render.state, 'DONE');
  const settings = await call('wornways_render_settings');
  assert.ok(settings.renderSettings.some((setting) => setting.name === 'camera'));
  assert.ok(settings.library.activityCount >= 1);
  const refused = await call('wornways_render', { preset: 'nope' });
  assert.equal(refused.renderVideo.render, null);
  assert.equal(refused.renderVideo.userErrors[0].code, 'INVALID');

  const deleted = await call('wornways_delete_video', { id: done.video.id });
  assert.ok(deleted.deleteVideo.video.deletedAt);
  const restored = await call('wornways_restore_video', { id: done.video.id });
  assert.equal(restored.restoreVideo.video.deletedAt, null);
  await call('wornways_delete_video', { id: done.video.id });
}
