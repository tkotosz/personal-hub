import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composeSdls } from './compose.ts';
import { brokenQueries } from './queries.ts';
import type { KnownOperation } from './registry.ts';

const link = 'extend schema @link(url: "https://specs.apollo.dev/federation/v2.9", import: ["@key", "@shareable", "@listSize"])\n';
const walks = `${link}
  type PublicWalk { name: String! meters: Int! }
  type Query { publicWalks: [PublicWalk!]! @listSize(assumedSize: 30) publicWalk(slug: String!): PublicWalk }`;
const rocks = `${link}
  type PublicRock { name: String! }
  type Query { publicRocks: [PublicRock!]! @listSize(assumedSize: 10) }`;
const apiSchema = composeSdls(
  [
    { service: 'walks', url: 'http://walks', sdl: walks },
    { service: 'rocks', url: 'http://rocks', sdl: rocks },
  ],
  'public',
).publicSdl;
const query = (name: string, document: string): KnownOperation => ({ variant: 'public', source: `${name}.graphql`, document });

test('a saved query may ask what the public schemas offer together', () => {
  assert.deepEqual(brokenQueries(apiSchema, [query('home', 'query Home { publicWalks { name } publicRocks { name } }')]), []);
});

test('a query that is not valid is named with what is wrong, the others are not', () => {
  const broken = brokenQueries(apiSchema, [
    query('home', 'query Home { publicWalks { name } }'),
    query('field', 'query Field { publicWalks { name height } }'),
    query('argument', 'query Argument { publicWalk { name } }'),
    query('text', 'query Text { publicWalks {'),
  ]);
  assert.deepEqual(broken.map(({ source }) => source), ['field.graphql', 'argument.graphql', 'text.graphql']);
  assert.match(broken[0].message, /height/);
  assert.match(broken[1].message, /slug/);
  assert.match(broken[2].message, /Syntax Error/);
});

test('without a public schema every saved query is broken, and none is no problem', () => {
  assert.deepEqual(brokenQueries(null, [query('home', 'query Home { publicWalks { name } }')]), [
    { source: 'home.graphql', message: 'No service offers public data.' },
  ]);
  assert.deepEqual(brokenQueries(null, []), []);
});
