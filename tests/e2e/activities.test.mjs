// The activities service with the platform, when it runs on this machine (from the
// personal-hub-activities repository: `make up` there, with files running too): a made-up Strava
// export goes in through the hub's files, the imported activity points to its original file in
// files, a rename in the admin app's Activities screen waits for Strava and Ride with GPS (not
// connected locally), and Claude's activities tools. Skipped when activities is not running.
// Garmin is never called: no key is set here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { env, eventually, logIn, openBrowser, tokenOf } from './helpers.mjs';
import { connect } from './mcp-client.mjs';

const ADMIN = `https://${env.ADMIN_HOST}`;
// Made-up: one ride on 2025-06-01 07:30 UTC with synthetic points (fixtures/strava-export.zip).
const EXPORT = readFileSync(new URL('./fixtures/strava-export.zip', import.meta.url));
const STARTED = '2025-06-01T07:30:00.000Z';

async function graphql(context, token, query, variables = {}) {
  const answer = await context.request.post(`${ADMIN}/graphql`, { headers: { authorization: `Bearer ${token}` }, data: { query, variables } });
  const body = await answer.json();
  assert.equal(body.errors, undefined, JSON.stringify(body.errors));
  return body.data;
}

/** True when the composed admin API has the activities service's and files' types. */
async function activitiesRun(context, token) {
  const data = await graphql(context, token, '{ activity: __type(name: "Activity") { name } file: __type(name: "File") { name } }');
  return data.activity !== null && data.file !== null;
}

/** The made-up ride, once the import has brought it in (an earlier run may have brought it already). */
async function importedRide(context, token) {
  return eventually(async () => {
    const data = await graphql(
      context,
      token,
      'query { activities(from: "2025-06-01T00:00:00Z", to: "2025-06-02T00:00:00Z") { nodes { id name startedAt source file { id } } } }',
    );
    return data.activities.nodes.find((a) => Date.parse(a.startedAt) === Date.parse(STARTED)) ?? undefined;
  }, 60_000);
}

test("activities: a made-up Strava export comes in through files; the activity points to its file; a rename waits for Strava and Ride with GPS; Claude's tools", async (t) => {
  const context = await openBrowser(t);
  const page = await logIn(context);
  const token = await tokenOf(page);
  if (!(await activitiesRun(context, token))) {
    t.skip('activities (and files) are not running on this machine (start them from their repositories)');
    return;
  }
  const auth = { authorization: `Bearer ${token}` };

  // The owner uploads the export to the activities folder, then starts the import.
  const path = `activities/imports/e2e-${Date.now()}.zip`;
  const put = await context.request.put(`${ADMIN}/files/${path}`, { headers: { ...auth, 'content-type': 'application/zip' }, data: EXPORT });
  assert.equal(put.status(), 201);
  const started = await graphql(context, token, 'mutation ($p: String!) { importStravaExport(path: $p) { started userErrors { message } } }', { p: path });
  assert.deepEqual(started.importStravaExport, { started: true, userErrors: [] });

  const ride = await importedRide(context, token);
  assert.equal(ride.source, 'STRAVA_EXPORT');
  assert.ok(ride.file?.id, 'the activity points to its original file in files');
  assert.equal((await context.request.head(`${ADMIN}/ids/${ride.file.id}`, { headers: auth })).status(), 200);

  // The screen: the connections, then a rename of the opened activity.
  await page.goto(`${ADMIN}/activities`);
  await page.getByRole('heading', { name: 'Activities', level: 1 }).waitFor();
  const statusLine = page.locator('.status-line');
  await statusLine.getByText('Garmin', { exact: true }).waitFor();
  await statusLine.getByText('Strava', { exact: true }).waitFor();
  await statusLine.getByText('Ride with GPS', { exact: true }).waitFor();
  await page.goto(`${ADMIN}/activities?activity=${encodeURIComponent(ride.id)}`);
  await page.getByRole('heading', { name: ride.name, level: 1 }).waitFor();
  await page.getByRole('button', { name: 'Rename' }).click();
  const renaming = page.getByRole('dialog', { name: 'Rename' });
  const name = `Made-up e2e ride ${Date.now()}`;
  await renaming.getByLabel('Name').fill(name);
  await renaming.getByLabel('Description').fill('Renamed by the end-to-end check');
  await renaming.getByRole('button', { name: 'Save' }).click();
  await page.getByRole('heading', { name, level: 1 }).waitFor();
  // Strava and Ride with GPS are not connected here: the name waits for both.
  await page.getByText('Name still to send to Strava').waitFor();
  await page.getByText('Name still to send to Ride with GPS').waitFor();

  // Claude's tools, from a browser without a Dex session, so the MCP login shows Dex's password page.
  const client = await connect(await openBrowser(t), env.ADMIN_EMAIL);
  t.after(() => client.close());
  const { tools } = await client.listTools();
  const names = tools.map((tool) => tool.name).filter((n) => n.startsWith('activities_')).sort();
  assert.deepEqual(names, [
    'activities_get',
    'activities_import_strava_export',
    'activities_list',
    'activities_rename',
    'activities_status',
    'activities_sync',
    'activities_totals',
    'activities_track',
  ]);
  assert.equal(tools.find((tool) => tool.name === 'activities_list').annotations?.readOnlyHint, true);
  assert.equal(tools.find((tool) => tool.name === 'activities_rename').annotations?.readOnlyHint, false);
  assert.ok(tools.find((tool) => tool.name === 'activities_list').description.includes(`${ADMIN}/activities?activity=`));

  const got = JSON.parse((await client.callTool({ name: 'activities_get', arguments: { id: ride.id } })).content[0].text);
  assert.equal(got.activity.name, name);
  assert.equal(got.activity.file.id, ride.file.id);
  const track = JSON.parse((await client.callTool({ name: 'activities_track', arguments: { id: ride.id, maxPoints: 10 } })).content[0].text);
  assert.ok(track.activity.track.points.length > 0 && track.activity.track.points.length <= 10);
  const totals = JSON.parse(
    (await client.callTool({ name: 'activities_totals', arguments: { groupBy: 'ALL', from: '2025-06-01T00:00:00Z', to: '2025-06-02T00:00:00Z' } })).content[0].text,
  );
  assert.equal(totals.activityTotals[0].count, 1);
  const status = JSON.parse((await client.callTool({ name: 'activities_status', arguments: {} })).content[0].text);
  assert.deepEqual(status.titleTargets.map((target) => target.name).sort(), ['ridewithgps', 'strava']);

  assert.equal((await context.request.delete(`${ADMIN}/files/${path}`, { headers: auth })).status(), 204);
});
