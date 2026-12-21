// Stand-in identity provider (JWKS, tokens signed here) and the one subgraph of the gateway
// check: `fixtureClient` answers the x-hub-client and authorization headers it received, and
// every request that reaches the subgraph is counted.
import { generateKeyPairSync, sign } from 'node:crypto';
import { createServer } from 'node:http';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'fixture', alg: 'RS256', use: 'sig' };

function token(claims) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const message = [
    encode({ alg: 'RS256', kid: jwk.kid }),
    encode({
      iss: 'http://fixture:8080/dex',
      aud: 'admin',
      sub: 'synthetic-owner',
      email: 'fixture@example.test',
      email_verified: true,
      exp: Math.floor(Date.now() / 1000) + 300,
      ...claims,
    }),
  ].join('.');
  return message + '.' + sign('sha256', Buffer.from(message), privateKey).toString('base64url');
}

let calls = 0;
createServer(async (request, response) => {
  const json = (status, value) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  switch (request.url) {
    case '/dex/keys':
      return json(200, { keys: [jwk] });
    case '/fixture/tokens':
      return json(200, {
        admin: token({}),
        claude: token({ aud: 'claude' }),
        expired: token({ exp: 1 }),
        wrongOwner: token({ email: 'someone@example.test' }),
        wrongAudience: token({ aud: 'other-app' }),
      });
    case '/fixture/calls':
      return json(200, { calls });
    case '/graphql/admin': {
      calls += 1;
      let body = '';
      for await (const chunk of request) body += chunk;
      const { query } = JSON.parse(body);
      if (query.includes('fixtureClient')) {
        return json(200, {
          data: { fixtureClient: JSON.stringify({ client: request.headers['x-hub-client'] ?? null, authorization: request.headers.authorization ?? null }) },
        });
      }
      return json(400, { errors: [{ message: 'Unexpected fixture operation' }] });
    }
    default:
      return json(404, {});
  }
}).listen(8080);
