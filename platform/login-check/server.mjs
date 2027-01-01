// login-check: the door for requests that need the login but are not GraphQL (the file route
// and the thumbnail route of photos).
// The proxy asks it before passing such a request on (Traefik forward auth): it checks the login
// token exactly as gateway-admin does (signature with the identity provider's keys, issuer,
// expiry, audience among the allowed apps, the one allowed, verified email address) and answers
//   200 with `Authorization: Bearer <OWNER_TOKEN>` and `X-Hub-Client: admin-app`, which the proxy
//       puts on the request it passes on, so the service behind it sees the owner and never the
//       login token, and knows who acts (contract/graphql-conventions.md, "Who is calling");
//   401 for a missing, malformed or invalid token; 403 for a valid token of another account.
// No dependencies: Node's crypto verifies RS256 signatures with the provider's JSON Web Keys.
import { createServer } from 'node:http';
import { createPublicKey, verify } from 'node:crypto';

function env(name) {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
}

const ISSUER = env('IDENTITY_ISSUER');
const JWKS_URL = env('IDENTITY_JWKS_URL');
const ALLOWED_APPS = env('ALLOWED_APPS').split(',');
const ADMIN_EMAIL = env('ADMIN_EMAIL').toLowerCase();
const OWNER_TOKEN = env('OWNER_TOKEN');
const CLOCK_SKEW_SECONDS = 30;

/** The provider's signing keys by key id; fetched again when a token names an unknown one. */
let keys = new Map();
let keysFetchedAt = 0;

async function keyFor(kid) {
  if (!keys.has(kid) && Date.now() - keysFetchedAt > 10_000) {
    const response = await fetch(JWKS_URL);
    if (!response.ok) throw new Error(`keys: HTTP ${response.status}`);
    const { keys: list } = await response.json();
    keys = new Map(list.filter((k) => k.kty === 'RSA').map((k) => [k.kid, createPublicKey({ key: k, format: 'jwk' })]));
    keysFetchedAt = Date.now();
  }
  return keys.get(kid);
}

const decode = (part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));

/** 'owner' for the allowed account's valid token, 'other' for another valid one, else null. */
export async function check(authorization) {
  const match = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(authorization ?? '');
  if (!match) return null;
  const [, headerPart, payloadPart, signaturePart] = match;
  let header;
  let claims;
  try {
    header = decode(headerPart);
    claims = decode(payloadPart);
  } catch {
    return null;
  }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') return null;
  const key = await keyFor(header.kid);
  if (!key) return null;
  const signed = Buffer.from(`${headerPart}.${payloadPart}`);
  if (!verify('RSA-SHA256', signed, key, Buffer.from(signaturePart, 'base64url'))) return null;

  const now = Math.floor(Date.now() / 1000);
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== ISSUER) return null;
  if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_SECONDS < now) return null;
  if (typeof claims.nbf === 'number' && claims.nbf - CLOCK_SKEW_SECONDS > now) return null;
  if (!audiences.some((audience) => ALLOWED_APPS.includes(audience))) return null;

  const email = typeof claims.email === 'string' ? claims.email.toLowerCase() : null;
  return claims.email_verified === true && email === ADMIN_EMAIL ? 'owner' : 'other';
}

createServer(async (request, response) => {
  if (request.url === '/health') return response.writeHead(200).end('ok');
  let result = null;
  try {
    result = await check(request.headers.authorization);
  } catch (error) {
    console.log(JSON.stringify({ level: 'error', msg: 'login check failed', error: String(error) }));
    return response.writeHead(503).end();
  }
  if (result === 'owner') return response.writeHead(200, { authorization: `Bearer ${OWNER_TOKEN}`, 'x-hub-client': 'admin-app' }).end();
  const status = result === 'other' ? 403 : 401;
  console.log(JSON.stringify({ level: 'info', msg: 'refused', status, path: request.headers['x-forwarded-uri'] }));
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: status === 403 ? 'forbidden' : 'unauthenticated' }));
}).listen(8080, () => console.log(JSON.stringify({ level: 'info', msg: 'login-check listening on 8080' })));
