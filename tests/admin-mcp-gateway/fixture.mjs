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
      exp: Math.floor(Date.now() / 1000) + 60,
      ...claims,
    }),
  ].join('.');
  return message + '.' + sign('sha256', Buffer.from(message), privateKey).toString('base64url');
}

let calls = 0;
let traceparent = null;
createServer(async (request, response) => {
  function json(status, value) {
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
  }
  switch (request.url) {
    case '/dex/keys':
      return json(200, { keys: [jwk] });
    case '/fixture/tokens':
      return json(200, {
        browser: token({}),
        agent: token({ aud: 'claude' }),
        expired: token({ exp: 1 }),
        wrongIssuer: token({ iss: 'https://other.example.test/dex' }),
        wrongOwner: token({ email: 'someone@example.test' }),
        unverifiedOwner: token({ email_verified: false }),
      });
    case '/fixture/calls':
      return json(200, { calls });
    case '/fixture/traceparent':
      return json(200, { traceparent });
    case '/graphql/admin': {
      calls += 1;
      traceparent = request.headers.traceparent ?? null;
      if (request.headers.authorization !== `Bearer ${process.env.OWNER_TOKEN}`) {
        return json(401, { errors: [{ message: 'Fixture did not get its expected credential' }] });
      }
      let body = '';
      for await (const chunk of request) body += chunk;
      const { query, variables } = JSON.parse(body);
      for (const field of ['fixtureRead', 'fixtureWrite']) {
        if (query.includes(field)) {
          return json(200, { data: { [field]: `${variables.value}:${request.headers['x-correlation-id'] ?? '-'}` } });
        }
      }
      if (query.includes('fixtureOther')) return json(200, { data: { fixtureOther: 'browser result' } });
      return json(400, { errors: [{ message: 'Unexpected fixture operation' }] });
    }
    default:
      return json(404, {});
  }
}).listen(8080);
