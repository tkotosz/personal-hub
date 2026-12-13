// The search platform service with the platform (contract/search.md): its admin API composed into
// gateway-admin, a reindex asked for and recorded, a blank query finding nothing, and, when
// activities runs and sends documents, an activity found by a word of its own name. No personal
// data is printed: the check compares counts and ids only.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { env, eventually, logIn, openBrowser, tokenOf } from './helpers.mjs';

const ADMIN = `https://${env.ADMIN_HOST}`;

async function graphql(context, token, query, variables = {}) {
  const answer = await context.request.post(`${ADMIN}/graphql`, { headers: { authorization: `Bearer ${token}` }, data: { query, variables } });
  const json = await answer.json();
  assert.equal(json.errors, undefined, JSON.stringify(json.errors));
  return json.data;
}

test('search: a reindex is recorded, a blank query finds nothing, an activity is found by its name', async (t) => {
  const context = await openBrowser(t);
  const token = await tokenOf(await logIn(context));

  // A platform service: it always runs with the platform (docs/architecture.md).
  const asked = await graphql(context, token, 'mutation { reindexSearch(services: ["activities"]) { reindex { reindexId services } userErrors { code } } }');
  assert.deepEqual(asked.reindexSearch.userErrors, []);
  assert.deepEqual(asked.reindexSearch.reindex.services, ['activities']);
  const refused = await graphql(context, token, 'mutation { reindexSearch(services: ["Not a name"]) { reindex { reindexId } userErrors { code path } } }');
  assert.deepEqual(refused.reindexSearch, { reindex: null, userErrors: [{ code: 'INVALID_SERVICE_NAME', path: ['services', '0'] }] });

  const status = await graphql(context, token, '{ searchStatus { documentCount lastReindex { reindexId completed } } }');
  assert.equal(status.searchStatus.lastReindex.reindexId, asked.reindexSearch.reindex.reindexId);
  const blank = await graphql(context, token, '{ search(query: "   ") { nodes { title } totalCount } }');
  assert.deepEqual(blank.search, { nodes: [], totalCount: 0 });

  // activities answers the reindex when it runs and sends search documents (its own repository)
  const activities = await graphql(context, token, '{ activity: __type(name: "Activity") { name } }');
  if (activities.activity === null) {
    t.diagnostic('activities is not running: the found-by-name part is skipped');
    return;
  }
  const answered = await eventually(async () => {
    const data = await graphql(context, token, '{ searchStatus { lastReindex { completed } services { service documentCount } } }');
    return data.searchStatus.lastReindex.completed.includes('activities') ? data.searchStatus : undefined;
  }, 120_000);
  assert.ok(answered, 'activities answered the reindex (its worker runs and consumes the search transport)');
  const sent = answered.services.find((s) => s.service === 'activities');
  if (sent === undefined || sent.documentCount === 0) {
    t.diagnostic('activities has no activities here: the found-by-name part is skipped');
    return;
  }
  const first = await graphql(context, token, '{ activities(first: 1) { nodes { id name } } }');
  const activity = first.activities.nodes[0];
  const word = activity.name.split(/\s+/).find((w) => w.length >= 4) ?? activity.name;
  const found = await graphql(context, token, '{ search(query: $q, services: ["activities"], first: 50) { nodes { documentId link titleParts { match } } } }'.replace('$q', JSON.stringify(word)));
  const hit = found.search.nodes.find((n) => n.documentId === activity.id);
  assert.ok(hit, 'the activity is found by a word of its name');
  assert.equal(hit.link, `/activities/${activity.id}`);
  assert.ok(hit.titleParts.some((p) => p.match), 'a part of the title is marked');
});
