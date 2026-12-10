import { useEffect, useState } from 'react';
import { ErrorResponse, type User, type UserManager } from 'oidc-client-ts';
import { createUserManager, isUsable, isUserKey, loadConfig } from './auth.ts';
import { GreetingsScreen } from './GreetingsScreen.tsx';

type State =
  | { kind: 'loading' }
  | { kind: 'signed-out'; users: UserManager }
  | { kind: 'signed-in'; users: UserManager; user: User }
  | { kind: 'failed'; message: string };

/**
 * When this tab last tried a silent login (prompt=none). A tab tries at most once a minute,
 * so it can never loop between the app and Dex; otherwise it shows "Log in".
 */
const LAST_SILENT_LOGIN = 'last-silent-login';
const SILENT_LOGIN_PAUSE_MS = 60_000;

function silentLoginAllowed(): boolean {
  const last = Number(sessionStorage.getItem(LAST_SILENT_LOGIN) ?? 0);
  return Date.now() - last > SILENT_LOGIN_PAUSE_MS;
}

/** Asks Dex whether you are still logged in, without a screen; Dex answers at /callback. */
async function silentLogin(users: UserManager): Promise<void> {
  sessionStorage.setItem(LAST_SILENT_LOGIN, String(Date.now()));
  await users.signinRedirect({ prompt: 'none' });
}

/**
 * Login gate. Tokens are shared by all tabs (localStorage), so a new tab is usually logged in
 * at once. Without usable tokens the tab asks Dex silently whether you are still logged in
 * (Dex keeps a login session); only when it says no does the "Log in" button appear.
 */
export function App() {
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    (async () => {
      const users = createUserManager(await loadConfig());
      if (location.pathname === '/callback') {
        try {
          await users.signinRedirectCallback();
        } catch (error) {
          // Dex's answer to a silent login when it has no session: show "Log in".
          if (!(error instanceof ErrorResponse && error.error === 'login_required')) throw error;
        }
        history.replaceState(null, '', '/');
      }

      /** Shows whatever tokens are stored now: a renewal or logout may come from another tab. */
      const showStoredUser = async () => {
        const user = await users.getUser();
        setState(isUsable(user) ? { kind: 'signed-in', users, user } : { kind: 'signed-out', users });
      };
      // This tab renewed the tokens.
      users.events.addUserLoaded((user) => setState({ kind: 'signed-in', users, user }));
      // Another tab renewed the tokens, or logged out.
      addEventListener('storage', (event) => {
        if (isUserKey(event.key)) void showStoredUser();
      });
      // Two tabs may renew at once, and the refresh token changes on every use, so the slower
      // tab's renewal fails. It then uses the tokens the faster tab stored, if they are fine.
      users.events.addSilentRenewError(() => void showStoredUser());

      const user = await users.getUser();
      if (isUsable(user)) {
        setState({ kind: 'signed-in', users, user });
      } else if (silentLoginAllowed()) {
        await silentLogin(users);
      } else {
        setState({ kind: 'signed-out', users });
      }
    })().catch((error: unknown) => setState({ kind: 'failed', message: String(error) }));
  }, []);

  switch (state.kind) {
    case 'loading':
      return <main className="centered">Loading…</main>;
    case 'failed':
      return (
        <main className="centered">
          <p className="error">Could not start: {state.message}</p>
          <a href="/">Try again</a>
        </main>
      );
    case 'signed-out':
      return (
        <main className="centered">
          <h1>personal-hub</h1>
          <button className="primary" onClick={() => void state.users.signinRedirect()}>
            Log in
          </button>
        </main>
      );
    case 'signed-in': {
      // Ends the Dex session and removes the shared tokens, so every tab is logged out;
      // Dex then sends the browser back to the app's start page.
      const signOut = () => void state.users.signoutRedirect();
      // The gateway no longer accepts the token (401): get fresh tokens through Dex's session,
      // or show "Log in" when a silent login was just tried.
      const sessionExpired = () =>
        void (async () => {
          await state.users.removeUser();
          if (silentLoginAllowed()) await silentLogin(state.users);
          else setState({ kind: 'signed-out', users: state.users });
        })();
      return (
        <>
          <header className="topbar">
            <strong>personal-hub</strong>
            <span className="muted">{state.user.profile.email}</span>
            <button onClick={signOut}>Log out</button>
          </header>
          <GreetingsScreen token={state.user.access_token} onSessionExpired={sessionExpired} />
        </>
      );
    }
  }
}
