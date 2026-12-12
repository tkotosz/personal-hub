import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useApi } from './useApi.ts';
import {
  connectTitleTarget,
  disconnectTitleTarget,
  duration,
  getActivity,
  getConnections,
  importStravaExport,
  km,
  listActivities,
  renameActivity,
  setGarminKey,
  syncActivities,
  TARGET_LABEL,
  titleTargetAuthorizeUrl,
  type Activity,
  type ActivityFilter,
  type ActivityPage,
  type GarminConnection,
  type TitleTarget,
} from './activities.ts';
import { newState, redirectUri, takeRideWithGpsCallback } from './ridewithgps.ts';

type Props = { token: string; onSessionExpired: () => void };

const when = (iso: string | null, none = '—') => (iso === null ? none : new Date(iso).toLocaleString());
const day = (iso: string) => new Date(iso).toLocaleDateString();
const NO_FILTER: ActivityFilter = { from: null, to: null, sport: null };

/**
 * The owner's activities from the activities service: the Garmin connection (key, sync), where
 * names are kept the same (Strava, Ride with GPS), importing a Strava export, and the list with
 * filters; an activity opens to rename it, see its file and the names still to send.
 * `/activities?activity=<id>` opens one directly (Claude's links).
 */
export function ActivitiesScreen({ token, onSessionExpired }: Props) {
  const { busy, error, setError, run, succeeded } = useApi(onSessionExpired);
  const [garmin, setGarmin] = useState<GarminConnection | null>(null);
  const [targets, setTargets] = useState<TitleTarget[]>([]);
  const [page, setPage] = useState<ActivityPage | null>(null);
  const [filter, setFilter] = useState<ActivityFilter>(NO_FILTER);
  const [draftFilter, setDraftFilter] = useState<ActivityFilter>(NO_FILTER);
  const [opened, setOpened] = useState<Activity | null>(null);
  const [editing, setEditing] = useState<{ name: string; description: string } | null>(null);
  const [key, setKey] = useState({ key: '', expiresAt: '' });
  const [exportPath, setExportPath] = useState('activities/imports/');
  const [notice, setNotice] = useState<string | null>(null);

  const reloadConnections = useCallback(
    () =>
      run(async () => {
        const answer = await getConnections(token);
        setGarmin(answer.garminConnection);
        setTargets(answer.titleTargets);
      }),
    [run, token],
  );
  const reloadList = useCallback(() => run(async () => setPage(await listActivities(token, filter, null))), [run, token, filter]);

  useEffect(() => void reloadConnections(), [reloadConnections]);
  useEffect(() => void reloadList(), [reloadList]);

  // Coming back from Ride with GPS: hand the code to the activities service.
  useEffect(() => {
    const answer = takeRideWithGpsCallback();
    if (answer === null) return;
    if ('error' in answer) {
      setError(answer.error);
      return;
    }
    void (async () => {
      if (succeeded(await run(() => connectTitleTarget(token, 'ridewithgps', answer.code, redirectUri())))) {
        setNotice('Ride with GPS is connected: names go there from now on.');
        await reloadConnections();
      }
    })();
  }, [run, succeeded, setError, token, reloadConnections]);

  // A link to one activity.
  useEffect(() => {
    const id = new URLSearchParams(location.search).get('activity');
    if (id === null) return;
    void run(async () => {
      const activity = await getActivity(token, id);
      if (activity === null) setError('No activity with this id.');
      else setOpened(activity);
    });
  }, [run, setError, token]);

  const loadMore = () =>
    run(async () => {
      if (page === null) return;
      const next = await listActivities(token, filter, page.pageInfo.endCursor);
      setPage({ ...next, nodes: [...page.nodes, ...next.nodes] });
    });

  const open = (activity: Activity) => {
    setOpened(activity);
    setEditing(null);
    history.replaceState(null, '', `/activities?activity=${encodeURIComponent(activity.id)}`);
  };
  const close = () => {
    setOpened(null);
    setEditing(null);
    history.replaceState(null, '', '/activities');
  };

  const onRename = async (event: FormEvent) => {
    event.preventDefault();
    if (opened === null || editing === null) return;
    const result = await run(() => renameActivity(token, opened.id, editing.name, editing.description));
    if (succeeded(result) && result?.activity) {
      setOpened(result.activity);
      setEditing(null);
      setNotice('Renamed; the name goes to Strava and Ride with GPS too.');
      await reloadList();
    }
  };

  const onSetKey = async (event: FormEvent) => {
    event.preventDefault();
    const result = await run(() => setGarminKey(token, key.key, key.expiresAt === '' ? null : key.expiresAt));
    if (succeeded(result) && result?.garminConnection) {
      setGarmin(result.garminConnection);
      setKey({ key: '', expiresAt: '' });
      setNotice('The Garmin key is kept.');
    }
  };

  const onSync = async () => {
    if (succeeded(await run(() => syncActivities(token)))) setNotice('Sync started: new activities show up in a minute.');
  };

  const onImport = async (event: FormEvent) => {
    event.preventDefault();
    if (succeeded(await run(() => importStravaExport(token, exportPath.trim())))) {
      setNotice('Import started: names, and the activities the hub lacks, come in over the next minutes.');
    }
  };

  const connectRideWithGps = () =>
    run(async () => {
      const url = await titleTargetAuthorizeUrl(token, 'ridewithgps', redirectUri(), newState());
      if (url === null) setError('Ride with GPS is not set up on the server (its API client id and secret).');
      else location.assign(url);
    });

  const onDisconnect = async (target: string) => {
    if (succeeded(await run(() => disconnectTitleTarget(token, target)))) await reloadConnections();
  };

  const onFilter = (event: FormEvent) => {
    event.preventDefault();
    setFilter({
      from: draftFilter.from || null,
      to: draftFilter.to || null,
      sport: draftFilter.sport?.trim() || null,
    });
  };

  return (
    <main className="content">
      <h1>Activities</h1>
      {notice !== null && <p className="ok" role="status">{notice}</p>}
      {error !== null && <p className="error" role="alert">{error}</p>}

      {garmin !== null && (
        <section className="card" aria-label="Garmin">
          <div>
            <strong>Garmin</strong>{' '}
            {garmin.keySet ? (
              <span className="muted">key set{garmin.keyExpiresAt !== null && <>, expires {day(garmin.keyExpiresAt)}</>}</span>
            ) : (
              <span className="muted">no key yet: create a Personal API key in Garmin Connect</span>
            )}
          </div>
          <div className="muted">
            Last sync: {when(garmin.lastSyncAt, 'never')}
            {garmin.lastSyncAt !== null && garmin.lastSyncError === null && (
              <> · {garmin.lastSyncAdded ?? 0} added, {garmin.lastSyncRenamed ?? 0} renamed</>
            )}
          </div>
          {garmin.lastSyncError !== null && <p className="error">Last sync stopped: {garmin.lastSyncError}</p>}
          <form className="edit" onSubmit={(e) => void onSetKey(e)}>
            <input type="password" value={key.key} onChange={(e) => setKey({ ...key, key: e.target.value })} placeholder="Personal API key" aria-label="Garmin key" autoComplete="off" />
            <input type="date" value={key.expiresAt} onChange={(e) => setKey({ ...key, expiresAt: e.target.value })} aria-label="Key expires" />
            <button className="primary" disabled={busy || key.key.trim() === ''}>{garmin.keySet ? 'Replace key' : 'Save key'}</button>
          </form>
          <div className="actions">
            <button disabled={busy || !garmin.keySet} onClick={() => void onSync()}>Sync now</button>
          </div>
        </section>
      )}

      {targets.length > 0 && (
        <section className="card" aria-label="Names elsewhere">
          <strong>Names kept the same on</strong>
          <ul className="list">
            {targets.map((target) => (
              <li key={target.name}>
                <div className="message">
                  <span>{TARGET_LABEL[target.name] ?? target.name}</span>
                  <span className={`badge ${target.connected ? 'active' : 'expired'}`}>
                    {target.connected ? 'Connected' : target.configured ? 'Not connected' : 'Not set up'}
                  </span>
                </div>
                <div className="actions">
                  {target.connected ? (
                    <button disabled={busy} onClick={() => void onDisconnect(target.name)}>Disconnect</button>
                  ) : target.name === 'ridewithgps' && target.configured ? (
                    <button className="primary" disabled={busy} onClick={() => void connectRideWithGps()}>Connect</button>
                  ) : target.name === 'strava' && target.configured ? (
                    <span className="muted">Connect with <code>activities:connect-strava</code> on the server</span>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card" aria-label="Import a Strava export">
        <strong>Import a Strava export</strong>
        <span className="muted">
          Names for the activities the hub has, and the ones it lacks. <a href="/browse?upload=1&folder=activities">Upload the ZIP</a> to the
          activities folder first.
        </span>
        <form className="edit" onSubmit={(e) => void onImport(e)}>
          <input value={exportPath} onChange={(e) => setExportPath(e.target.value)} aria-label="Export path in files" />
          <button disabled={busy || !exportPath.trim().endsWith('.zip')}>Import</button>
        </form>
      </section>

      {opened !== null && (
        <section className="card" aria-label="Opened activity">
          <div className="message">
            <strong>{opened.name}</strong>
            <span className="muted">
              {opened.sport} · {when(opened.startedAt)} · {km(opened.distanceMeters)} · {duration(opened.durationSeconds)}
              {opened.elevationGainMeters !== null && <> · {Math.round(opened.elevationGainMeters)} m up</>}
            </span>
          </div>
          {opened.description !== '' && <p>{opened.description}</p>}
          {editing === null ? (
            <div className="actions">
              <button disabled={busy} onClick={() => setEditing({ name: opened.name, description: opened.description })}>Rename</button>
              {opened.file !== null && <a href={`/browse?file=${encodeURIComponent(opened.file.id)}`}>Original file</a>}
              <button onClick={close}>Close</button>
            </div>
          ) : (
            <form className="edit" onSubmit={(e) => void onRename(e)}>
              <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} aria-label="Name" autoFocus />
              <input value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} placeholder="Description" aria-label="Description" />
              <button className="primary" disabled={busy || editing.name.trim() === ''}>Save</button>
              <button type="button" onClick={() => setEditing(null)}>Cancel</button>
            </form>
          )}
          {opened.pendingTitlePushes.length > 0 && (
            <ul className="muted">
              {opened.pendingTitlePushes.map((push) => (
                <li key={push.target}>
                  Waiting to go to {TARGET_LABEL[push.target] ?? push.target}
                  {push.nextAttemptAt !== null && <> (next try {when(push.nextAttemptAt)})</>}
                  {push.lastError !== null && <>: {push.lastError}</>}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <form className="create" onSubmit={onFilter} aria-label="Filter">
        <input type="date" value={draftFilter.from ?? ''} onChange={(e) => setDraftFilter({ ...draftFilter, from: e.target.value })} aria-label="From" />
        <input type="date" value={draftFilter.to ?? ''} onChange={(e) => setDraftFilter({ ...draftFilter, to: e.target.value })} aria-label="Until" />
        <input value={draftFilter.sport ?? ''} onChange={(e) => setDraftFilter({ ...draftFilter, sport: e.target.value })} placeholder="Sport (cycling, running…)" aria-label="Sport" />
        <button disabled={busy}>Filter</button>
      </form>

      {page === null ? (
        <p className="muted">Loading…</p>
      ) : page.nodes.length === 0 ? (
        <p className="muted">No activities{filter === NO_FILTER ? ' yet: set the Garmin key and sync' : ' match'}.</p>
      ) : (
        <ul className="list">
          {page.nodes.map((activity) => (
            <li key={activity.id}>
              <div className="message">
                <a
                  href={`/activities?activity=${encodeURIComponent(activity.id)}`}
                  onClick={(event) => {
                    event.preventDefault();
                    open(activity);
                  }}
                >
                  {activity.name}
                </a>
                <span className="badge draft">{activity.sport}</span>
                <span className="muted">
                  {day(activity.startedAt)} · {km(activity.distanceMeters)} · {duration(activity.durationSeconds)}
                </span>
                {activity.pendingTitlePushes.length > 0 && <span className="badge changed">name to send</span>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {page !== null && (
        <footer className="muted">
          {page.nodes.length} of {page.totalCount}
          {page.pageInfo.hasNextPage && (
            <button disabled={busy} onClick={() => void loadMore()}>Load more</button>
          )}
        </footer>
      )}
    </main>
  );
}
