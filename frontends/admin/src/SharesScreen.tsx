import { useCallback, useEffect, useState } from 'react';
import { useApi } from './useApi.ts';
import { listShares, revokeShare, shareState, type SharePage } from './shares.ts';

type Props = { token: string; onSessionExpired: () => void };

const when = (iso: string | null, none: string) => (iso === null ? none : new Date(iso).toLocaleString());

/**
 * Every public link to a file, made by the owner or by a service: who made it, until when it
 * works, how often it was downloaded. A link can be copied or revoked (it stops at once).
 */
export function SharesScreen({ token, onSessionExpired }: Props) {
  const { busy, error, run, succeeded } = useApi(onSessionExpired);
  const [page, setPage] = useState<SharePage | null>(null);
  const [confirmingRevoke, setConfirmingRevoke] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(() => run(async () => setPage(await listShares(token, null))), [run, token]);
  useEffect(() => void reload(), [reload]);

  const loadMore = () =>
    run(async () => {
      if (page === null) return;
      const next = await listShares(token, page.pageInfo.endCursor);
      setPage({ ...next, nodes: [...page.nodes, ...next.nodes] });
    });

  const copy = (url: string) =>
    run(async () => {
      await navigator.clipboard.writeText(url);
      setNotice('Link copied.');
    });

  const onRevoke = async (id: string) => {
    setConfirmingRevoke(null);
    if (succeeded(await run(() => revokeShare(token, id)))) {
      setNotice('The link no longer works.');
      await reload();
    }
  };

  return (
    <main className="content">
      <h1>Shares</h1>
      <p className="muted">Public links to files: anyone with a link can download the file until it expires or is revoked.</p>

      {notice !== null && <p className="ok" role="status">{notice}</p>}
      {error !== null && <p className="error" role="alert">{error}</p>}

      {page === null ? (
        <p className="muted">Loading…</p>
      ) : page.nodes.length === 0 ? (
        <p className="muted">No links yet. Share a file from the Files screen.</p>
      ) : (
        <ul className="list">
          {page.nodes.map((share) => {
            const state = shareState(share);
            return (
              <li key={share.id}>
                <div className="message">
                  <a href={`/browse?file=${encodeURIComponent(share.file.id)}`}>{share.fileName}</a>
                  <span className={`badge ${state}`}>{state === 'active' ? 'Active' : state === 'expired' ? 'Expired' : 'Revoked'}</span>
                  <span className="muted">
                    by {share.createdBy} · {share.views} {share.views === 1 ? 'view' : 'views'}
                    {share.lastViewedAt !== null && <> (last {when(share.lastViewedAt, '')})</>} ·{' '}
                    {state === 'revoked'
                      ? `revoked ${when(share.revokedAt, '')}`
                      : `${state === 'expired' ? 'expired' : 'expires'} ${when(share.expiresAt, 'never')}`}
                  </span>
                </div>
                <div className="actions">
                  {state === 'active' && (
                    <>
                      <button disabled={busy} onClick={() => void copy(share.url)}>Copy link</button>
                      {confirmingRevoke === share.id ? (
                        <>
                          <button className="danger" disabled={busy} onClick={() => void onRevoke(share.id)}>Really revoke</button>
                          <button onClick={() => setConfirmingRevoke(null)}>Keep</button>
                        </>
                      ) : (
                        <button disabled={busy} onClick={() => setConfirmingRevoke(share.id)}>Revoke</button>
                      )}
                    </>
                  )}
                </div>
              </li>
            );
          })}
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
