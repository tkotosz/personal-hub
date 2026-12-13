// A tiny subgraph that exists only for personal-hub's own end-to-end check, so the platform
// (login, gateways, composition) is tested without any real service. One field on the admin
// API and one on the public API; `_service { sdl }` for composition; its MCP tool files at
// `/mcp-tools/<variant>.graphql`. Also an endpoint behind login-check (`/fixture-files/…`),
// answering with the Authorization header it received.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { buildSchema, graphql } from 'graphql';

const federation = 'extend schema @link(url: "https://specs.apollo.dev/federation/v2.3", import: ["@shareable"])\n';
const sdl = {
  // fixtureCaller: the Authorization header the gateway sent (the owner's token, contract/files.md).
  admin: 'type Query { fixtureAdmin: String fixtureCaller: String }',
  public: 'type Query { fixturePublic: String }',
};
const schemas = Object.fromEntries(
  Object.entries(sdl).map(([variant, typeDefs]) => [
    variant,
    buildSchema(`${typeDefs.replace('}', ' _service: _Service! }')}\ntype _Service { sdl: String! }`),
  ]),
);
const answers = { fixtureAdmin: 'admin answer', fixturePublic: 'public answer' };

createServer(async (request, response) => {
  // Behind login-check (the fixture-files route): shows what the service behind it receives.
  if (request.url?.startsWith('/fixture-files/')) {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ authorization: request.headers.authorization ?? null }));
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
    rootValue: { ...answers, fixtureCaller: request.headers.authorization ?? null, _service: { sdl: federation + sdl[variant] } },
  });
  response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
}).listen(4000);
