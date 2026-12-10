import { useCallback, useEffect, useState } from 'react';
import type { User, UserManager } from 'oidc-client-ts';
import { createUserManager, isUsable, loadConfig } from './auth.ts';
import { GreetingsScreen } from './GreetingsScreen.tsx';

type State =
  | { kind: 'loading' }
  | { kind: 'signed-out'; users: UserManager }
  | { kind: 'signed-in'; users: UserManager; user: User }
  | { kind: 'failed'; message: string };

/** Login gate: finishes the OIDC redirect, then shows the app or the sign-in screen. */
export function App() {
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    (async () => {
      const users = createUserManager(await loadConfig());
      if (location.pathname === '/callback') {
        await users.signinRedirectCallback();
        history.replaceState(null, '', '/');
      }
      // A renewed token replaces the old one; a failed renewal ends the session.
      users.events.addUserLoaded((user) => setState({ kind: 'signed-in', users, user }));
      users.events.addSilentRenewError(() => void users.removeUser().then(() => setState({ kind: 'signed-out', users })));
      const user = await users.getUser();
      setState(isUsable(user) ? { kind: 'signed-in', users, user } : { kind: 'signed-out', users });
    })().catch((error: unknown) => setState({ kind: 'failed', message: String(error) }));
  }, []);

  const signOut = useCallback(async (users: UserManager) => {
    await users.removeUser();
    setState({ kind: 'signed-out', users });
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
    case 'signed-in':
      return (
        <>
          <header className="topbar">
            <strong>personal-hub</strong>
            <span className="muted">{state.user.profile.email}</span>
            <button onClick={() => void signOut(state.users)}>Log out</button>
          </header>
          <GreetingsScreen token={state.user.access_token} onSessionExpired={() => void signOut(state.users)} />
        </>
      );
  }
}
