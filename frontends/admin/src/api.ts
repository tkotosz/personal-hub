/** Raised when the gateway does not accept the token (401): expired or invalid. */
export class SessionExpired extends Error {}

/** Raised when the gateway refuses the account (403): logged in, but not the allowed one. */
export class NotAllowed extends Error {
  constructor() {
    super('This account is not allowed here. Log out and log in with the allowed account.');
  }
}

export type UserError = { path: string[] | null; code: string; message: string };

/**
 * Sends one GraphQL operation to gateway-admin (the proxy routes /graphql to it). Each request starts
 * a trace with a fresh W3C traceparent, so the gateway and services continue it.
 */
export async function graphql<T>(accessToken: string, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch('/graphql', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${accessToken}`,
      traceparent: `00-${randomHex(16)}-${randomHex(8)}-01`,
    },
    body: JSON.stringify({ query, variables }),
  });
  if (response.status === 401) throw new SessionExpired();
  if (response.status === 403) throw new NotAllowed();
  const body = (await response.json()) as { data?: T; errors?: { message: string }[] };
  if (body.errors !== undefined && body.errors.length > 0) {
    throw new Error(body.errors.map((e) => e.message).join('; '));
  }
  if (body.data === undefined) throw new Error(`Unexpected response (HTTP ${response.status})`);
  return body.data;
}

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
}
