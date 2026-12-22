// A tiny subgraph that exists only for personal-hub's own end-to-end check, so the platform
// (login, gateways, composition) is tested without any real service. One field on the admin
// API and one on the public API; `_service { sdl }` for composition; its MCP tool files at
// `/mcp-tools/<variant>.graphql`. Also an endpoint behind login-check (`/fixture-files/…`),
// answering with the Authorization and x-hub-client headers it received; and for connections, a connections.yaml,
// a stand-in provider's token address, and the credential connections gives the fixture.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { buildSchema, graphql } from 'graphql';

const federation = 'extend schema @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@shareable"])\n';
const sdl = {
  // fixtureCaller: the Authorization header the gateway sent (the owner's token, contract/files.md).
  // fixtureCredential: what connections answered the fixture for a provider (status and body, JSON).
  admin: 'type Query { fixtureAdmin: String fixtureCaller: String fixtureCredential(provider: String!): String }',
  public: 'type Query { fixturePublic: String }',
};
const schemas = Object.fromEntries(
  Object.entries(sdl).map(([variant, typeDefs]) => [
    variant,
    buildSchema(`${typeDefs.replace('}', ' _service: _Service! }')}\ntype _Service { sdl: String! }`),
  ]),
);
const answers = { fixtureAdmin: 'admin answer', fixturePublic: 'public answer' };

// A stand-in provider's token address (contract/connections.md): the code `fixture-code` and
// the refresh tokens it gave are good; each answer is a new pair of tokens for an hour.
let given = 0;
const refreshTokens = new Set();
async function token(request, response) {
  let body = '';
  for await (const chunk of request) body += chunk;
  const form = new URLSearchParams(body);
  const good = form.get('client_id') === 'fixture-client' && form.get('client_secret') === 'fixture-secret'
    && ((form.get('grant_type') === 'authorization_code' && form.get('code') === 'fixture-code')
      || (form.get('grant_type') === 'refresh_token' && refreshTokens.has(form.get('refresh_token'))));
  if (!good) {
    response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid_grant' }));
    return;
  }
  given += 1;
  refreshTokens.add(`fixture-refresh-${given}`);
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
    access_token: `fixture-access-${given}`,
    refresh_token: `fixture-refresh-${given}`,
    expires_in: 3600,
    account: { name: 'Fixture account' },
  }));
}

/** The fixture's credential of a provider, asked of connections with its own token. */
async function credential(provider) {
  const answer = await fetch(`http://connections:8080/connections/${encodeURIComponent(provider)}/credential`, {
    headers: { authorization: `Bearer ${process.env.SERVICE_TOKEN ?? ''}` },
  });
  return JSON.stringify({ status: answer.status, body: await answer.json() });
}

createServer(async (request, response) => {
  if (request.method === 'GET' && request.url === '/connections.yaml') {
    response.writeHead(200, { 'content-type': 'application/yaml' }).end(readFileSync(new URL('connections.yaml', import.meta.url)));
    return;
  }
  if (request.method === 'POST' && request.url === '/oauth/token') {
    await token(request, response);
    return;
  }
  // Behind login-check (the fixture-files route): shows what the service behind it receives.
  if (request.url?.startsWith('/fixture-files/')) {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      authorization: request.headers.authorization ?? null,
      client: request.headers['x-hub-client'] ?? null,
    }));
    return;
  }
  // Its MCP tool files (contract/mcp-tools.md).
  const tools = { '/mcp-tools/admin.graphql': 'admin', '/mcp-tools/public.graphql': 'public' }[request.url ?? ''];
  if (request.method === 'GET' && tools !== undefined) {
    response.writeHead(200, { 'content-type': 'application/graphql; charset=utf-8' }).end(readFileSync(new URL(`mcp-tools/${tools}.graphql`, import.meta.url)));
    return;
  }
  const variant = { '/graphql/admin': 'admin', '/graphql/public': 'public' }[request.url ?? ''];
  if (request.method !== 'POST' || variant === undefined) {
    response.writeHead(404).end();
    return;
  }
  let body = '';
  for await (const chunk of request) body += chunk;
  const { query, variables } = JSON.parse(body);
  const result = await graphql({
    schema: schemas[variant],
    source: query,
    variableValues: variables,
    rootValue: {
      ...answers,
      fixtureCaller: request.headers.authorization ?? null,
      fixtureCredential: ({ provider }) => credential(provider),
      _service: { sdl: federation + sdl[variant] },
    },
  });
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
}).listen(4000);
