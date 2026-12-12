/**
 * Connecting Ride with GPS for renames: the activities service gives the authorization address
 * (its API client id), Ride with GPS sends the browser back to /ridewithgps/callback with a code
 * and the state, and the app hands the code to the service (connectTitleTarget), which trades it
 * for a token with its client secret. Like connecting Drive, the answer is kept in the tab first,
 * so a login that may happen in between does not lose it.
 */
const PENDING = 'ridewithgps-connect';
const ANSWER = 'ridewithgps-connect-answer';

export const RIDEWITHGPS_CALLBACK_PATH = '/ridewithgps/callback';
export const redirectUri = () => `${location.origin}${RIDEWITHGPS_CALLBACK_PATH}`;

export function newState(): string {
  const state = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  sessionStorage.setItem(PENDING, state);
  return state;
}

/** Called first thing at start: keeps Ride with GPS's answer and moves to the activities screen. */
export function keepRideWithGpsCallback(): void {
  if (location.pathname !== RIDEWITHGPS_CALLBACK_PATH) return;
  sessionStorage.setItem(ANSWER, location.search);
  history.replaceState(null, '', '/activities');
}

/** The answer, once, checked against the state kept when connecting started; null when there is none. */
export function takeRideWithGpsCallback(): { code: string } | { error: string } | null {
  const answer = sessionStorage.getItem(ANSWER);
  if (answer === null) return null;
  sessionStorage.removeItem(ANSWER);
  const state = sessionStorage.getItem(PENDING);
  sessionStorage.removeItem(PENDING);
  const params = new URLSearchParams(answer);
  if (params.get('error') !== null) return { error: `Ride with GPS answered: ${params.get('error')}` };
  const code = params.get('code');
  if (code === null || state === null || params.get('state') !== state) {
    return { error: 'This answer from Ride with GPS does not belong to a connection started here. Try again.' };
  }
  return { code };
}
