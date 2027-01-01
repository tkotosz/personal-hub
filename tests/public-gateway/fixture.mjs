// The one subgraph of the public gateway check, and a service with a picture: `fixtureLines` answers
// that many lines, `fixtureBroken` an error, and every request that reaches the subgraph is counted.
// `fixtureAddress` refuses a text that is not Unicode, as PHP's JSON reader does, and `fixtureDown` answers
// as a proxy before a dead service would. `fixtureStages` is only asked for in a query that costs too much, so
// it never gets here. What they say about themselves must not reach a visitor.
import { createServer } from 'node:http';

let calls = 0;
createServer(async (request, response) => {
  const json = (status, value) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  switch (request.url) {
    case '/fixture/calls':
      return json(200, { calls });
    case '/pictures/owl-rock':
      // all the same bytes: it would shrink to nothing if it were compressed
      return response.writeHead(200, { 'content-type': 'image/webp', 'x-robots-tag': 'all' }).end(Buffer.alloc(20_000, 'x'));
    case '/graphql/public': {
      calls += 1;
      let body = '';
      for await (const chunk of request) body += chunk;
      const { query, variables } = JSON.parse(body);
      if (query.includes('fixtureDown')) {
        return response.writeHead(502, { 'content-type': 'text/html' }).end('<h1>fixture-secret: no answer from the database</h1>');
      }
      if (query.includes('fixtureAddress')) {
        if (Object.values(variables ?? {}).every((value) => value.isWellFormed())) return json(200, { data: { fixtureAddress: 'lantern-way' } });
        return json(400, { errors: [{ message: 'fixture-secret: expected a JSON body', extensions: { code: 'FIXTURE_SECRET' } }] });
      }
      const data = {};
      const errors = [];
      // The gateway may ask for a field under another name, with its own names for the variables.
      for (const [, alias, field, count] of query.matchAll(/(?:(\w+)\s*:\s*)?(fixtureLines|fixtureBroken)\b(?:\s*\(\s*count\s*:\s*\$?(\w+)\s*\))?/g)) {
        const key = alias ?? field;
        if (field === 'fixtureLines') {
          data[key] = Array.from({ length: Number(variables?.[count] ?? count) }, (_, i) => `Lantern Way, stage ${i + 1}`);
        } else {
          data[key] = null;
          // with the code of the gateway's own error about the cost, which is not hidden
          errors.push({ message: 'fixture-secret: broken on purpose', path: [key], extensions: { code: 'COST_ESTIMATED_TOO_EXPENSIVE', http: { status: 418, headers: { 'x-fixture-secret': '1' } } } });
        }
      }
      return json(200, errors.length > 0 ? { data, errors, extensions: { from: 'fixture-secret' } } : { data });
    }
    default:
      return json(404, {});
  }
}).listen(8080);
