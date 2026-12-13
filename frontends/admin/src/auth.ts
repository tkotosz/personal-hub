import { UserManager, WebStorageStateStore, type User } from 'oidc-client-ts';

/**
 * Written by the admin container from its environment (see nginx/default.conf.template).
 * `driveClientId`: the Google OAuth client for connecting the files service to Google Drive;
 * `pickerApiKey` and `googleProjectNumber`: for Google's file picker ("Add from Drive"); each
 * empty when not set up.
 */
export type AppConfig = { authority: string; clientId: string; driveClientId: string; pickerApiKey: string; googleProjectNumber: string };

export async function loadConfig(): Promise<AppConfig> {
  const response = await fetch('/config.json', { cache: 'no-store' });
  if (!response.ok) throw new Error(`config.json: HTTP ${response.status}`);
  return (await response.json()) as AppConfig;
}

/**
 * OpenID Connect Authorization Code flow with PKCE (a public client: no secret).
 *
 * The tokens are kept in localStorage, shared by every tab of the app: a new tab is logged in
 * at once. That is safe enough here because the page runs only its own scripts (a strict
 * Content-Security-Policy, nothing from other sites), the access token lives an hour and the
 * refresh token changes on every use. `offline_access` gives the refresh token, which renews
 * the access token shortly before it expires. When the tokens are gone, Dex's login session
 * logs the tab in silently (see App).
 */
export function createUserManager(config: AppConfig): UserManager {
  return new UserManager({
    authority: config.authority,
    client_id: config.clientId,
    redirect_uri: `${location.origin}/callback`,
    post_logout_redirect_uri: `${location.origin}/`,
    response_type: 'code',
    scope: 'openid email profile offline_access',
    userStore: new WebStorageStateStore({ store: localStorage }),
    automaticSilentRenew: true,
  });
}

/** The localStorage keys under which oidc-client-ts keeps the logged-in user. */
export function isUserKey(key: string | null): boolean {
  return key !== null && key.startsWith('oidc.user:');
}

export function isUsable(user: User | null): user is User {
  return user !== null && !user.expired;
}
