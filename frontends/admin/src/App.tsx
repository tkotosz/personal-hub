import { useEffect, useState } from 'react';
import { ErrorResponse, type User, type UserManager } from 'oidc-client-ts';
import { createUserManager, isUsable, isUserKey, loadConfig, type AppConfig } from './auth.ts';
import { ActivitiesScreen } from './ActivitiesScreen.tsx';
import { keepDriveCallback } from './drive.ts';
import { FilesScreen } from './FilesScreen.tsx';
import { GreetingsScreen } from './GreetingsScreen.tsx';
import { keepRideWithGpsCallback } from './ridewithgps.ts';
import { SharesScreen } from './SharesScreen.tsx';
import { VideosScreen } from './VideosScreen.tsx';

type State =
  | { kind: 'loading' }
  | { kind: 'signed-out'; users: UserManager }
  | { kind: 'signed-in'; users: UserManager; user: User; config: AppConfig }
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

/**
 * Where the tab was before a login sent it to Dex (a link to a file, for example), so it comes
 * back there instead of to the start page.
 */
const RETURN_TO = 'return-to';

function rememberPlace() {
  if (location.pathname !== '/callback') sessionStorage.setItem(RETURN_TO, location.pathname + location.search);
}

function returnPlace(): string {
  const place = sessionStorage.getItem(RETURN_TO) ?? '/';
  sessionStorage.removeItem(RETURN_TO);
  return place.startsWith('/') && !place.startsWith('//') ? place : '/';
}

/** Asks Dex whether you are still logged in, without a screen; Dex answers at /callback. */
async function silentLogin(users: UserManager): Promise<void> {
  sessionStorage.setItem(LAST_SILENT_LOGIN, String(Date.now()));
  rememberPlace();
  await users.signinRedirect({ prompt: 'none' });
}

/**
 * The screens, by address: `/activities` the activities, `/videos` Wornways videos, `/browse`
 * files, `/shares` the public links, anything else the greetings.
 */
type Screen = 'greetings' | 'activities' | 'videos' | 'files' | 'shares';
const SCREENS: { screen: Screen; path: string; label: string }[] = [
  { screen: 'greetings', path: '/', label: 'Greetings' },
  { screen: 'activities', path: '/activities', label: 'Activities' },
  { screen: 'videos', path: '/videos', label: 'Videos' },
  { screen: 'files', path: '/browse', label: 'Files' },
  { screen: 'shares', path: '/shares', label: 'Shares' },
];
const screenAt = (path: string): Screen => SCREENS.find((s) => s.path !== '/' && s.path === path)?.screen ?? 'greetings';

/**
 * Login gate. Tokens are shared by all tabs (localStorage), so a new tab is usually logged in
 * at once. Without usable tokens the tab asks Dex silently whether you are still logged in
 * (Dex keeps a login session); only when it says no does the "Log in" button appear.
 */
export function App() {
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [screen, setScreen] = useState<Screen>(() => screenAt(location.pathname));

  useEffect(() => {
    const onBack = () => setScreen(screenAt(location.pathname));
    addEventListener('popstate', onBack);
    return () => removeEventListener('popstate', onBack);
  }, []);

  useEffect(() => {
    (async () => {
      // Google's answer for connecting Drive, kept before a login may send the tab to Dex.
      keepDriveCallback();
      // Ride with GPS's answer for connecting renames, kept the same way.
      keepRideWithGpsCallback();
      setScreen(screenAt(location.pathname));
      const config = await loadConfig();
      const users = createUserManager(config);
      if (location.pathname === '/callback') {
        try {
          await users.signinRedirectCallback();
        } catch (error) {
          // Dex's answer to a silent login when it has no session: show "Log in".
          if (!(error instanceof ErrorResponse && error.error === 'login_required')) throw error;
        }
        history.replaceState(null, '', returnPlace());
        setScreen(screenAt(location.pathname));
      }

      /** Shows whatever tokens are stored now: a renewal or logout may come from another tab. */
      const showStoredUser = async () => {
        const user = await users.getUser();
        setState(isUsable(user) ? { kind: 'signed-in', users, user, config } : { kind: 'signed-out', users });
      };
      // This tab renewed the tokens.
      users.events.addUserLoaded((user) => setState({ kind: 'signed-in', users, user, config }));
      // Another tab renewed the tokens, or logged out.
      addEventListener('storage', (event) => {
        if (isUserKey(event.key)) void showStoredUser();
      });
      // Two tabs may renew at once, and the refresh token changes on every use, so the slower
      // tab's renewal fails. It then uses the tokens the faster tab stored, if they are fine.
      users.events.addSilentRenewError(() => void showStoredUser());

      const user = await users.getUser();
      if (isUsable(user)) {
        setState({ kind: 'signed-in', users, user, config });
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
          <button
            className="primary"
            onClick={() => {
              rememberPlace();
              void state.users.signinRedirect();
            }}
          >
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
            <nav className="screens">
              {SCREENS.map((s) => (
                <a
                  key={s.screen}
                  href={s.path}
                  aria-current={screen === s.screen ? 'page' : undefined}
                  onClick={(event) => {
                    event.preventDefault();
                    history.pushState(null, '', s.path);
                    setScreen(s.screen);
                  }}
                >
                  {s.label}
                </a>
              ))}
            </nav>
            <span className="muted">{state.user.profile.email}</span>
            <button onClick={signOut}>Log out</button>
          </header>
          {screen === 'activities' ? (
            <ActivitiesScreen token={state.user.access_token} onSessionExpired={sessionExpired} />
          ) : screen === 'videos' ? (
            <VideosScreen token={state.user.access_token} onSessionExpired={sessionExpired} />
          ) : screen === 'files' ? (
            <FilesScreen token={state.user.access_token} driveClientId={state.config.driveClientId} onSessionExpired={sessionExpired} />
          ) : screen === 'shares' ? (
            <SharesScreen token={state.user.access_token} onSessionExpired={sessionExpired} />
          ) : (
            <GreetingsScreen token={state.user.access_token} onSessionExpired={sessionExpired} />
          )}
        </>
      );
    }
  }
}
