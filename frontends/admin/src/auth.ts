import { UserManager, WebStorageStateStore, type User } from 'oidc-client-ts';

/** Written by the admin container from its environment (see nginx/default.conf.template). */
export type AppConfig = { authority: string; clientId: string };

export async function loadConfig(): Promise<AppConfig> {
  const response = await fetch('/config.json', { cache: 'no-store' });
  if (!response.ok) throw new Error(`config.json: HTTP ${response.status}`);
  return (await response.json()) as AppConfig;
}

/**
 * OpenID Connect Authorization Code flow with PKCE (a public client: no secret).
 *
 * The tokens are kept in this tab's sessionStorage: gone when the tab closes, never in
 * localStorage. The identity provider keeps no login session of its own, so keeping them
 * only in memory would ask for the password again on every reload. `offline_access` gives a
 * refresh token, which renews the short-lived access token shortly before it expires.
 */
export function createUserManager(config: AppConfig): UserManager {
  return new UserManager({
    authority: config.authority,
    client_id: config.clientId,
    redirect_uri: `${location.origin}/callback`,
    post_logout_redirect_uri: `${location.origin}/`,
    response_type: 'code',
    scope: 'openid email profile offline_access',
    userStore: new WebStorageStateStore({ store: sessionStorage }),
    automaticSilentRenew: true,
  });
}

export function isUsable(user: User | null): user is User {
  return user !== null && !user.expired;
}
