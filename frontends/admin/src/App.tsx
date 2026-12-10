import { useEffect, useState } from 'react';
import { ErrorResponse, type User, type UserManager } from 'oidc-client-ts';
import { createUserManager, isUsable, loadConfig } from './auth.ts';
import { GreetingsScreen } from './GreetingsScreen.tsx';

type State =
  | { kind: 'loading' }
  | { kind: 'signed-out'; users: UserManager }
  | { kind: 'signed-in'; users: UserManager; user: User }
  | { kind: 'failed'; message: string };

/**
 * Set in this tab while a silent login (prompt=none) is under way or has failed, so a tab
 * never loops: it asks the identity provider silently once, then shows "Log in".
 */
const SILENT_LOGIN_TRIED = 'silent-login-tried';

/**
 * Login gate. A tab without tokens first asks Dex silently whether you are still logged in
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
          // The silent attempt's answer when Dex has no session: show "Log in".
          if (!(error instanceof ErrorResponse && error.error === 'login_required')) throw error;
        }
        history.replaceState(null, '', '/');
      }
      // A renewed token replaces the old one; a failed renewal ends the session.
      users.events.addUserLoaded((user) => setState({ kind: 'signed-in', users, user }));
      users.events.addSilentRenewError(() => void users.removeUser().then(() => setState({ kind: 'signed-out', users })));

      const user = await users.getUser();
      if (isUsable(user)) {
        sessionStorage.removeItem(SILENT_LOGIN_TRIED);
        setState({ kind: 'signed-in', users, user });
      } else if (sessionStorage.getItem(SILENT_LOGIN_TRIED) === null) {
        sessionStorage.setItem(SILENT_LOGIN_TRIED, 'yes');
        await users.signinRedirect({ prompt: 'none' });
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
      // Ends the Dex session too (otherwise the next tab would log in silently again);
      // Dex then sends the browser back to the app's start page.
      const signOut = () => void state.users.signoutRedirect();
      // A token the gateway refuses (expired, or not the allowed account): forget it here.
      const sessionExpired = () => void state.users.removeUser().then(() => setState({ kind: 'signed-out', users: state.users }));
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
