// The one subgraph of the public gateway check, and a service with a picture: `fixtureLines` answers
// that many lines, `fixtureBroken` an error, and every request that reaches the subgraph is counted.
import { createServer } from 'node:http';

let calls = 0;
createServer(async (request, response) => {
  const json = (status, value) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  switch (request.url) {
    case '/fixture/calls':
      return json(200, { calls });
    case '/pictures/owl-rock':
      // all the same bytes: it would shrink to nothing if it were compressed
      return response.writeHead(200, { 'content-type': 'image/webp' }).end(Buffer.alloc(20_000, 'x'));
    case '/graphql/public': {
      calls += 1;
      let body = '';
      for await (const chunk of request) body += chunk;
      const { query, variables } = JSON.parse(body);
      const data = {};
      const errors = [];
      // The gateway may ask for a field under another name, with its own names for the variables.
      for (const [, alias, field, count] of query.matchAll(/(?:(\w+)\s*:\s*)?(fixtureLines|fixtureBroken)\b(?:\s*\(\s*count\s*:\s*\$?(\w+)\s*\))?/g)) {
        const key = alias ?? field;
        if (field === 'fixtureLines') {
          data[key] = Array.from({ length: Number(variables?.[count] ?? count) }, (_, i) => `Lantern Way, stage ${i + 1}`);
        } else {
          data[key] = null;
          errors.push({ message: 'Broken on purpose', path: [key] });
        }
      }
      return json(200, errors.length > 0 ? { data, errors } : { data });
    }
    default:
      return json(404, {});
  }
}).listen(8080);
