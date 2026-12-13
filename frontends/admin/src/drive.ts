/**
 * Connecting the files service to the owner's Google Drive: Google's consent screen (scopes
 * drive.file and drive.item, offline access, PKCE; drive.item so a folder picked in Google's
 * file picker may grant its contents, which is being tried out) sends the browser back to /drive/callback with a code; the
 * app hands code, redirect address and PKCE verifier to the files service (connectGoogleDrive),
 * which trades them for tokens with its client secret. The app never sees Google's tokens.
 */
const PENDING = 'drive-connect';

export const DRIVE_CALLBACK_PATH = '/drive/callback';

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function random(bytes: number): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

/** Sends the browser to Google's consent screen. */
export async function startDriveConnect(clientId: string): Promise<void> {
  const verifier = random(32);
  const state = random(16);
  sessionStorage.setItem(PENDING, JSON.stringify({ verifier, state }));
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: `${location.origin}${DRIVE_CALLBACK_PATH}`,
    response_type: 'code',
    scope: 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.item',
    access_type: 'offline',
    prompt: 'consent',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  }).toString();
  location.assign(url.toString());
}

export type DriveCallback = { code: string; redirectUri: string; codeVerifier: string } | { error: string };

const ANSWER = 'drive-connect-answer';

/**
 * Called first thing at start: on /drive/callback, keeps Google's answer in this tab and moves
 * to the files screen, so a login that may happen first (a redirect to Dex) does not lose it.
 */
export function keepDriveCallback(): void {
  if (location.pathname !== DRIVE_CALLBACK_PATH) return;
  sessionStorage.setItem(ANSWER, location.search);
  history.replaceState(null, '', '/browse');
}

/** Google's answer, once, checked against what startDriveConnect kept; null when there is none. */
export function takeDriveCallback(): DriveCallback | null {
  const answer = sessionStorage.getItem(ANSWER);
  if (answer === null) return null;
  sessionStorage.removeItem(ANSWER);
  const params = new URLSearchParams(answer);
  const pending = JSON.parse(sessionStorage.getItem(PENDING) ?? 'null') as { verifier: string; state: string } | null;
  sessionStorage.removeItem(PENDING);
  if (params.get('error') !== null) return { error: `Google answered: ${params.get('error')}` };
  const code = params.get('code');
  if (pending === null || code === null || params.get('state') !== pending.state) {
    return { error: 'This answer from Google does not belong to a connection started here. Try again.' };
  }
  return { code, redirectUri: `${location.origin}${DRIVE_CALLBACK_PATH}`, codeVerifier: pending.verifier };
}
