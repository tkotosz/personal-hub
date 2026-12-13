// An MCP client (the official TypeScript SDK) that connects the way the Claude apps do: the 401
// points to the protected resource metadata, which names Dex; the login happens in the browser
// at Dex's password page. Shared by the MCP checks.
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { env } from './helpers.mjs';

export const MCP_URL = `https://${env.ADMIN_HOST}/mcp`;
// The `claude` client's local redirect address (platform/identity/config.yaml).
const REDIRECT = 'http://localhost:33418/callback';

/** What an MCP client keeps between requests: its client id, the PKCE verifier and the tokens. */
function memoryAuthProvider() {
  const memory = {};
  return {
    memory,
    get redirectUrl() {
      return REDIRECT;
    },
    get clientMetadata() {
      return { client_name: 'e2e', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' };
    },
    clientInformation: () => ({ client_id: 'claude' }),
    tokens: () => memory.tokens,
    saveTokens: (tokens) => {
      memory.tokens = tokens;
    },
    redirectToAuthorization: (url) => {
      memory.authorizationUrl = url;
    },
    saveCodeVerifier: (verifier) => {
      memory.verifier = verifier;
    },
    codeVerifier: () => memory.verifier,
  };
}

/** Logs in at Dex's password page in the browser and returns the authorization code. */
async function logInAtDex(context, authorizationUrl, email) {
  const page = await context.newPage();
  // Dex redirects the browser there; the request itself fails, as nothing listens.
  const callback = page.waitForRequest((request) => request.url().startsWith(REDIRECT));
  await page.goto(authorizationUrl.toString());
  await page.locator('input[name=login]').fill(email);
  await page.locator('input[name=password]').fill(env.ADMIN_PASSWORD);
  await page.locator('button[type=submit]').click();
  // MCP clients ask with prompt=consent, so Dex asks once to grant access.
  await page.getByRole('button', { name: 'Grant Access' }).click();
  const code = new URL((await callback).url()).searchParams.get('code');
  assert.ok(code, 'Dex sent the browser back with a code');
  await page.close();
  return code;
}

/** Connects an MCP client as `email`, logging in when the server asks for it. */
export async function connect(context, email) {
  const provider = memoryAuthProvider();
  const transport = () => new StreamableHTTPClientTransport(new URL(MCP_URL), { authProvider: provider });
  try {
    const client = new Client({ name: 'e2e', version: '1.0.0' });
    await client.connect(transport());
    return client;
  } catch (error) {
    if (!(error instanceof UnauthorizedError)) throw error;
  }
  const code = await logInAtDex(context, provider.memory.authorizationUrl, email);
  await transport().finishAuth(code);
  const client = new Client({ name: 'e2e', version: '1.0.0' });
  await client.connect(transport());
  return client;
}
