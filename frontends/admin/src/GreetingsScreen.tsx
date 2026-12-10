import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useApi } from './useApi.ts';
import {
  createGreeting,
  deleteGreeting,
  listDeletedGreetings,
  listGreetings,
  publishGreeting,
  restoreGreeting,
  status,
  updateGreeting,
  type Greeting,
  type GreetingPage,
} from './greetings.ts';

type Props = { token: string; onSessionExpired: () => void };

const STATUS_LABEL = { draft: 'Draft', published: 'Published', changed: 'Edited since publishing' } as const;
const RETENTION_DAYS = 30;

/** List, create, edit, publish, delete and restore greetings. */
export function GreetingsScreen({ token, onSessionExpired }: Props) {
  const { busy, error, run, succeeded } = useApi(onSessionExpired);
  const [page, setPage] = useState<GreetingPage | null>(null);
  const [deleted, setDeleted] = useState<Greeting[]>([]);
  const [draft, setDraft] = useState('');
  const [editing, setEditing] = useState<{ id: string; message: string } | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);

  const reload = useCallback(
    () =>
      run(async () => {
        const [current, removed] = await Promise.all([listGreetings(token, null), listDeletedGreetings(token)]);
        setPage(current);
        setDeleted(removed.nodes);
      }),
    [run, token],
  );
  useEffect(() => void reload(), [reload]);

  const loadMore = () =>
    run(async () => {
      if (page === null) return;
      const next = await listGreetings(token, page.pageInfo.endCursor);
      setPage({ ...next, nodes: [...page.nodes, ...next.nodes] });
    });

  /** Runs a mutation; on success reloads the lists and returns true. */
  const mutate = async (action: () => ReturnType<typeof createGreeting>) => {
    const ok = succeeded(await run(action));
    if (ok) await reload();
    return ok;
  };

  const onCreate = async (event: FormEvent) => {
    event.preventDefault();
    if (await mutate(() => createGreeting(token, draft))) setDraft('');
  };

  const onSaveEdit = async (event: FormEvent) => {
    event.preventDefault();
    if (editing !== null && (await mutate(() => updateGreeting(token, editing.id, editing.message)))) setEditing(null);
  };

  const onDelete = async (greeting: Greeting) => {
    setConfirmingDelete(null);
    await mutate(() => deleteGreeting(token, greeting.id));
  };

  return (
    <main className="content">
      <h1>Greetings</h1>

      <form className="create" onSubmit={(e) => void onCreate(e)}>
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="New greeting" maxLength={280} aria-label="New greeting" />
        <button className="primary" disabled={busy || draft.trim() === ''}>
          Add
        </button>
      </form>

      {error !== null && <p className="error" role="alert">{error}</p>}
      {page === null ? (
        <p className="muted">Loading…</p>
      ) : page.nodes.length === 0 ? (
        <p className="muted">No greetings yet.</p>
      ) : (
        <ul className="list">
          {page.nodes.map((greeting) => (
            <li key={greeting.id}>
              {editing?.id === greeting.id ? (
                <form className="edit" onSubmit={(e) => void onSaveEdit(e)}>
                  <input value={editing.message} onChange={(e) => setEditing({ ...editing, message: e.target.value })} maxLength={280} aria-label="Message" autoFocus />
                  <button className="primary" disabled={busy}>Save</button>
                  <button type="button" onClick={() => setEditing(null)}>Cancel</button>
                </form>
              ) : (
                <>
                  <div className="message">
                    <span>{greeting.message}</span>
                    <span className={`badge ${status(greeting)}`}>{STATUS_LABEL[status(greeting)]}</span>
                  </div>
                  <div className="actions">
                    <button disabled={busy} onClick={() => setEditing({ id: greeting.id, message: greeting.message })}>Edit</button>
                    <button disabled={busy || status(greeting) === 'published'} onClick={() => void mutate(() => publishGreeting(token, greeting.id))}>
                      {greeting.publishedAt === null ? 'Publish' : 'Publish again'}
                    </button>
                    {confirmingDelete === greeting.id ? (
                      <>
                        <button className="danger" disabled={busy} onClick={() => void onDelete(greeting)}>Really delete</button>
                        <button onClick={() => setConfirmingDelete(null)}>Keep</button>
                      </>
                    ) : (
                      <button disabled={busy} onClick={() => setConfirmingDelete(greeting.id)}>Delete</button>
                    )}
                  </div>
                </>
              )}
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

      {deleted.length > 0 && (
        <>
          <h2>Recently deleted</h2>
          <p className="muted">Restorable for {RETENTION_DAYS} days, then removed for good.</p>
          <ul className="list">
            {deleted.map((greeting) => (
              <li key={greeting.id}>
                <div className="message">
                  <span>{greeting.message}</span>
                  <span className="muted">deleted {new Date(greeting.deletedAt ?? '').toLocaleString()}</span>
                </div>
                <div className="actions">
                  <button disabled={busy} onClick={() => void mutate(() => restoreGreeting(token, greeting.id))}>Restore</button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}
