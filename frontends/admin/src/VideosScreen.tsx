import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { downloadFile, formatSize } from './files.ts';
import { createShare, EXPIRY_CHOICES } from './shares.ts';
import { useApi } from './useApi.ts';
import {
  cancelRender,
  deleteVideo,
  getLibrary,
  getVideo,
  listDeletedVideos,
  listRenders,
  listVideos,
  parseSettingLines,
  PRESETS,
  renderVideo,
  restoreVideo,
  SIZES,
  syncLibrary,
  videoLength,
  type Library,
  type Render,
  type Video,
} from './wornways.ts';

type Props = { token: string; onSessionExpired: () => void };

const when = (iso: string | null) => (iso === null ? 'never' : new Date(iso).toLocaleString());

const EMPTY_FORM = { title: '', preset: 'recap', from: '', to: '', sports: '', durationSeconds: '', size: 'story', more: '', share: false };

const PHASE: Record<string, string> = {
  LIBRARY: 'syncing the activities',
  MAP: 'drawing the map',
  RENDERING: 'rendering',
  ENCODING: 'saving',
};

/**
 * Wornways videos: rendered on the server from the activities in the hub's files. A render is
 * queued and runs in the background (one at a time); the finished video plays here (fetched
 * through the file route with the login), can be downloaded, shared as a public link, deleted
 * and restored.
 */
export function VideosScreen({ token, onSessionExpired }: Props) {
  const { busy, error, setError, run, succeeded } = useApi(onSessionExpired);
  const [library, setLibrary] = useState<Library | null>(null);
  const [renders, setRenders] = useState<Render[]>([]);
  const [videos, setVideos] = useState<Video[] | null>(null);
  const [totalCount, setTotalCount] = useState(0);
  const [deleted, setDeleted] = useState<Video[]>([]);
  const [form, setForm] = useState(EMPTY_FORM);
  const [opened, setOpened] = useState<{ video: Video; url: string | null } | null>(null);
  const [sharing, setSharing] = useState<{ videoId: string; url: string | null } | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(
    () =>
      run(async () => {
        const [lib, recent, page, gone] = await Promise.all([
          getLibrary(token),
          listRenders(token),
          listVideos(token, null),
          listDeletedVideos(token),
        ]);
        setLibrary(lib);
        setRenders(recent);
        setVideos(page.nodes);
        setTotalCount(page.totalCount);
        setDeleted(gone.nodes);
      }),
    [run, token],
  );
  useEffect(() => void reload(), [reload]);

  // While a render is queued or running, follow it every two seconds (quietly, without "busy").
  const active = renders.some((r) => r.state === 'QUEUED' || r.state === 'RUNNING');
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      void (async () => {
        try {
          const recent = await listRenders(token);
          const finished = recent.some((r) => r.state === 'DONE' && renders.find((old) => old.id === r.id)?.state !== 'DONE');
          setRenders(recent);
          if (finished) setVideos((await listVideos(token, null)).nodes);
        } catch {
          /* the next tick tries again */
        }
      })();
    }, 2000);
    return () => clearInterval(timer);
  }, [active, renders, token]);

  // A link to one video.
  useEffect(() => {
    const id = new URLSearchParams(location.search).get('video');
    if (id === null) return;
    void run(async () => {
      const video = await getVideo(token, id);
      if (video === null) setError('No video with this id.');
      else await play(video);
    });
  }, [run, setError, token]);

  const play = async (video: Video) => {
    if (opened?.url) URL.revokeObjectURL(opened.url);
    setOpened({ video, url: null });
    history.replaceState(null, '', `/videos?video=${encodeURIComponent(video.id)}`);
    const blob = await downloadFile(token, video.file.id);
    setOpened({ video, url: URL.createObjectURL(blob) });
  };

  const close = () => {
    if (opened?.url) URL.revokeObjectURL(opened.url);
    setOpened(null);
    history.replaceState(null, '', '/videos');
  };

  const save = (video: Video) =>
    run(async () => {
      const url = URL.createObjectURL(await downloadFile(token, video.file.id));
      const link = document.createElement('a');
      link.href = url;
      link.download = `${video.title}.mp4`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    });

  const onRender = async (event: FormEvent) => {
    event.preventDefault();
    const sports = form.sports
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const result = await run(() =>
      renderVideo(token, {
        ...(form.title.trim() ? { title: form.title.trim() } : {}),
        ...(form.preset ? { preset: form.preset } : {}),
        ...(form.from.trim() ? { from: form.from.trim() } : {}),
        ...(form.to.trim() ? { to: form.to.trim() } : {}),
        ...(sports.length ? { sports } : {}),
        ...(form.durationSeconds ? { durationSeconds: Number(form.durationSeconds) } : {}),
        size: form.size,
        settings: parseSettingLines(form.more),
        share: form.share,
      }),
    );
    if (succeeded(result) && result?.render) {
      setRenders([result.render, ...renders]);
      setNotice('Render queued: it runs in the background, follow it below.');
    }
  };

  const onCancel = async (id: string) => {
    if (succeeded(await run(() => cancelRender(token, id)))) await reload();
  };

  const onSync = async () => {
    if (succeeded(await run(() => syncLibrary(token)))) setNotice('Sync started: new activities are in the library in a minute.');
  };

  const onShare = async (video: Video, days: number | null) => {
    const result = await run(() => createShare(token, video.file.id, days));
    if (succeeded(result) && result?.share) setSharing({ videoId: video.id, url: result.share.url });
  };

  const onDelete = async (id: string) => {
    setConfirmingDelete(null);
    if (succeeded(await run(() => deleteVideo(token, id)))) {
      if (opened?.video.id === id) close();
      await reload();
    }
  };

  const onRestore = async (id: string) => {
    if (succeeded(await run(() => restoreVideo(token, id)))) await reload();
  };

  const shareControls = (video: Video) =>
    sharing?.videoId !== video.id ? (
      <button disabled={busy} onClick={() => setSharing({ videoId: video.id, url: null })}>Share</button>
    ) : sharing.url === null ? (
      <span className="share-choices" role="group" aria-label={`Share ${video.title} for`}>
        <span className="muted">Public link for</span>
        {EXPIRY_CHOICES.map((choice) => (
          <button key={choice.label} disabled={busy} onClick={() => void onShare(video, choice.days)}>{choice.label}</button>
        ))}
        <button onClick={() => setSharing(null)}>Cancel</button>
      </span>
    ) : (
      <span className="share-choices">
        <input readOnly value={sharing.url} aria-label="Public link" onFocus={(e) => e.target.select()} />
        <button onClick={() => void navigator.clipboard.writeText(sharing.url!).then(() => setNotice('Link copied.'))}>Copy</button>
        <button onClick={() => setSharing(null)}>Done</button>
      </span>
    );

  const set = (field: keyof typeof EMPTY_FORM) => (event: { target: { value: string } }) =>
    setForm({ ...form, [field]: event.target.value });

  return (
    <main className="content">
      <h1>Videos</h1>
      <p className="muted">Wornways replays of your activities, rendered on the server.</p>

      {notice !== null && <p className="ok" role="status">{notice}</p>}
      {error !== null && <p className="error" role="alert">{error}</p>}

      {library !== null && (
        <section className="card" aria-label="Library">
          <div className="message">
            <strong>Library</strong>
            <span className="muted">
              {library.activityCount} activities from the activities folder · synced {when(library.lastSyncAt)}
            </span>
            {library.lastSyncError !== null && <span className="error">Last sync failed: {library.lastSyncError}</span>}
          </div>
          <div className="actions">
            <button disabled={busy} onClick={() => void onSync()}>Sync now</button>
          </div>
        </section>
      )}

      <section className="card" aria-label="New video">
        <strong>New video</strong>
        <form className="edit" onSubmit={(e) => void onRender(e)}>
          <select value={form.preset} onChange={set('preset')} aria-label="Preset">
            {PRESETS.map((p) => (
              <option key={p.name} value={p.name} title={p.help}>{p.label}</option>
            ))}
            <option value="">No preset</option>
          </select>
          <input value={form.from} onChange={set('from')} placeholder="From (2026-11 or 2026-11-05)" aria-label="From" />
          <input value={form.to} onChange={set('to')} placeholder="Until" aria-label="Until" />
          <input value={form.sports} onChange={set('sports')} placeholder="Sports (cycling, running…)" aria-label="Sports" />
          <input type="number" min={5} max={60} value={form.durationSeconds} onChange={set('durationSeconds')} placeholder="Seconds" aria-label="Length in seconds" />
          <select value={form.size} onChange={set('size')} aria-label="Size">
            {SIZES.map((s) => (
              <option key={s.name} value={s.name}>{s.label}</option>
            ))}
          </select>
          <input value={form.title} onChange={set('title')} placeholder="Title (optional)" aria-label="Title" />
          <textarea
            value={form.more}
            onChange={set('more')}
            placeholder={'More settings, one per line: camera=follow, totals-card=false…'}
            aria-label="More settings"
            rows={2}
          />
          <label className="muted">
            <input type="checkbox" checked={form.share} onChange={(e) => setForm({ ...form, share: e.target.checked })} /> Public link
            when done (30 days)
          </label>
          <button className="primary" disabled={busy}>Render</button>
        </form>
      </section>

      {renders.filter((r) => r.state !== 'DONE' && r.state !== 'CANCELLED').length > 0 && (
        <section aria-label="Renders">
          <h2>Renders</h2>
          <ul className="list">
            {renders
              .filter((r) => r.state !== 'DONE' && r.state !== 'CANCELLED')
              .map((r) => (
                <li key={r.id}>
                  <div className="message">
                    <span>{r.title}</span>
                    {r.state === 'RUNNING' && (
                      <>
                        <progress value={r.progress} max={1} aria-label={`${r.title} progress`} />
                        <span className="muted">
                          {PHASE[r.phase ?? ''] ?? 'working'} {r.phase === 'RENDERING' && `${Math.round(r.progress * 100)}%`}
                        </span>
                      </>
                    )}
                    {r.state === 'QUEUED' && (
                      <span className="badge draft">Queued{r.queuePosition ? `, ${r.queuePosition} before it` : ''}</span>
                    )}
                    {r.state === 'FAILED' && <span className="error">Failed: {r.error}</span>}
                  </div>
                  <div className="actions">
                    {r.state === 'QUEUED' && <button disabled={busy} onClick={() => void onCancel(r.id)}>Cancel</button>}
                  </div>
                </li>
              ))}
          </ul>
        </section>
      )}

      {opened !== null && (
        <section className="card opened" aria-label="Opened video">
          <div className="message">
            <strong>{opened.video.title}</strong>
            <span className="muted">
              {videoLength(opened.video.durationSeconds)} · {opened.video.width}×{opened.video.height} ·{' '}
              {formatSize(opened.video.sizeBytes)}
            </span>
          </div>
          {opened.url === null ? <p className="muted">Loading the video…</p> : <video src={opened.url} controls />}
          <div className="actions">
            <button disabled={busy} onClick={() => void save(opened.video)}>Download</button>
            {shareControls(opened.video)}
            <button onClick={close}>Close</button>
          </div>
        </section>
      )}

      <h2>Videos</h2>
      {videos === null ? (
        <p className="muted">Loading…</p>
      ) : videos.length === 0 ? (
        <p className="muted">No videos yet: render one above.</p>
      ) : (
        <ul className="list">
          {videos.map((video) => (
            <li key={video.id}>
              <div className="message">
                <a
                  href={`/videos?video=${encodeURIComponent(video.id)}`}
                  onClick={(event) => {
                    event.preventDefault();
                    void run(() => play(video));
                  }}
                >
                  {video.title}
                </a>
                <span className="muted">
                  {videoLength(video.durationSeconds)} · {video.activityCount} {video.activityCount === 1 ? 'activity' : 'activities'} ·{' '}
                  {formatSize(video.sizeBytes)} · {new Date(video.createdAt).toLocaleString()}
                </span>
                {video.shareUrl !== null && (
                  <a className="muted" href={video.shareUrl}>public link</a>
                )}
              </div>
              <div className="actions">
                {shareControls(video)}
                {confirmingDelete === video.id ? (
                  <>
                    <button className="danger" disabled={busy} onClick={() => void onDelete(video.id)}>Really delete</button>
                    <button onClick={() => setConfirmingDelete(null)}>Keep</button>
                  </>
                ) : (
                  <button disabled={busy} onClick={() => setConfirmingDelete(video.id)}>Delete</button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {videos !== null && videos.length > 0 && <footer className="muted">{videos.length} of {totalCount}</footer>}

      {deleted.length > 0 && (
        <section aria-label="Recently deleted videos">
          <h2>Recently deleted</h2>
          <ul className="list">
            {deleted.map((video) => (
              <li key={video.id}>
                <div className="message">
                  <span>{video.title}</span>
                  <span className="muted">deleted {when(video.deletedAt)}; restorable for 30 days</span>
                </div>
                <div className="actions">
                  <button disabled={busy} onClick={() => void onRestore(video.id)}>Restore</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
