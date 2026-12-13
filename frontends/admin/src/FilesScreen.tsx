import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useApi } from './useApi.ts';
import { startDriveConnect, takeDriveCallback } from './drive.ts';
import { pickFromDrive } from './drive-picker.ts';
import type { AppConfig } from './auth.ts';
import {
  addFromDrive,
  connectGoogleDrive,
  deleteFile,
  disconnectGoogleDrive,
  downloadFile,
  formatSize,
  getDrive,
  getDrivePicker,
  scanDrive,
  getFile,
  listDeletedFiles,
  listFiles,
  listFolders,
  previewKind,
  restoreFile,
  uploadFile,
  type DriveConnection,
  type FilePage,
  type Folder,
  type HubFile,
} from './files.ts';
import { createShare, EXPIRY_CHOICES } from './shares.ts';

type Props = { token: string; config: AppConfig; onSessionExpired: () => void };

const RETENTION_DAYS = 30;

/** The screen's place in the address bar: `/browse?folder=…&file=…&upload=1`. */
function readLocation() {
  const params = new URLSearchParams(location.search);
  return { folder: params.get('folder'), file: params.get('file'), upload: params.get('upload') === '1' };
}

function writeLocation(next: { folder: string | null; file: string | null }) {
  const params = new URLSearchParams();
  if (next.folder !== null) params.set('folder', next.folder);
  if (next.file !== null) params.set('file', next.file);
  const query = params.toString();
  history.replaceState(null, '', `/browse${query === '' ? '' : `?${query}`}`);
}

/** Saves a blob under a file name (the browser's download). */
function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/**
 * The platform's files: folders, upload, open (play or show), download, delete and restore,
 * and the connection to Google Drive. Bytes go through the file route (`/files/…`, `/ids/…`,
 * behind login-check); the list through GraphQL.
 */
export function FilesScreen({ token, config, onSessionExpired }: Props) {
  const { driveClientId } = config;
  const { busy, error, setError, run, succeeded } = useApi(onSessionExpired);
  const initial = useRef(readLocation());
  const [folder, setFolder] = useState<string | null>(initial.current.folder);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [page, setPage] = useState<FilePage | null>(null);
  const [deleted, setDeleted] = useState<HubFile[]>([]);
  const [drive, setDrive] = useState<DriveConnection | null>(null);
  const [opened, setOpened] = useState<{ file: HubFile; url: string | null } | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);
  const [uploadFolder, setUploadFolder] = useState(initial.current.folder ?? '');
  const [chosen, setChosen] = useState<File[]>([]);
  const [progress, setProgress] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // The file whose "Share" choices are open, and the link made for it.
  const [sharing, setSharing] = useState<{ fileId: string; url: string | null } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const reload = useCallback(
    () =>
      run(async () => {
        const [current, all, removed, connection] = await Promise.all([
          listFiles(token, folder, null),
          listFolders(token),
          listDeletedFiles(token),
          getDrive(token),
        ]);
        setPage(current);
        setFolders(all);
        setDeleted(removed.nodes);
        setDrive(connection);
      }),
    [run, token, folder],
  );
  useEffect(() => void reload(), [reload]);

  // Coming back from Google's consent screen: hand the code to the files service.
  useEffect(() => {
    const answer = takeDriveCallback();
    if (answer === null) return;
    if ('error' in answer) {
      setError(answer.error);
      return;
    }
    void (async () => {
      const result = await run(() => connectGoogleDrive(token, answer.code, answer.redirectUri, answer.codeVerifier));
      if (succeeded(result)) {
        setNotice('Google Drive is connected.');
        await reload();
      }
    })();
    // Once, at start.
  }, []);

  /** Shows one file: plays or shows it when the browser can, otherwise offers the download. */
  const open = useCallback(
    (file: HubFile) =>
      run(async () => {
        setOpened((previous) => {
          if (previous?.url) URL.revokeObjectURL(previous.url);
          return { file, url: null };
        });
        writeLocation({ folder, file: file.id });
        if (previewKind(file.mediaType) !== null) {
          const url = URL.createObjectURL(await downloadFile(token, file.id));
          setOpened({ file, url });
        }
      }),
    [run, token, folder],
  );

  // A link to one file (`?file=<id>`), for example from Claude.
  useEffect(() => {
    const id = initial.current.file;
    if (id === null) return;
    void run(async () => {
      const file = await getFile(token, id);
      if (file === null) setError('That file does not exist (any more).');
      else void open(file);
    });
    // Once, at start.
  }, []);

  // "Upload here" links (`?upload=1`) open the file chooser's form at once.
  useEffect(() => {
    if (initial.current.upload) document.getElementById('upload')?.scrollIntoView();
  }, []);

  const closeOpened = () => {
    if (opened?.url) URL.revokeObjectURL(opened.url);
    setOpened(null);
    writeLocation({ folder, file: null });
  };

  const choose = (name: string | null) => {
    setFolder(name);
    setUploadFolder(name ?? '');
    setOpened(null);
    writeLocation({ folder: name, file: null });
  };

  const loadMore = () =>
    run(async () => {
      if (page === null) return;
      const next = await listFiles(token, folder, page.pageInfo.endCursor);
      setPage({ ...next, nodes: [...page.nodes, ...next.nodes] });
    });

  const onUpload = async (event: FormEvent) => {
    event.preventDefault();
    const target = uploadFolder.trim().replace(/^\/+|\/+$/g, '');
    if (target === '' || chosen.length === 0) return;
    const done = await run(async () => {
      for (const [index, file] of chosen.entries()) {
        await uploadFile(token, `${target}/${file.name}`, file, (fraction) =>
          setProgress(`Uploading ${file.name} (${index + 1} of ${chosen.length}): ${Math.round(fraction * 100)}%`),
        );
      }
      return true;
    });
    setProgress(null);
    if (done) {
      setNotice(`Uploaded ${chosen.length === 1 ? chosen[0].name : `${chosen.length} files`} to ${target}.`);
      setChosen([]);
      if (fileInput.current) fileInput.current.value = '';
      await reload();
    }
  };

  const onDownload = (file: HubFile) => run(async () => save(await downloadFile(token, file.id), file.name));

  /** Runs a mutation; on success reloads the lists. */
  const mutate = async (action: () => ReturnType<typeof deleteFile>) => {
    const ok = succeeded(await run(action));
    if (ok) await reload();
    return ok;
  };

  const onDelete = async (file: HubFile) => {
    setConfirmingDelete(null);
    if (opened?.file.id === file.id) closeOpened();
    await mutate(() => deleteFile(token, file.id));
  };

  /** Makes a public link to the file (shares service); the link shows with a copy button. */
  const onShare = async (file: HubFile, days: number | null) => {
    const result = await run(() => createShare(token, file.id, days));
    if (succeeded(result) && result?.share) setSharing({ fileId: file.id, url: result.share.url });
  };

  const copyLink = (url: string) =>
    run(async () => {
      await navigator.clipboard.writeText(url);
      setNotice('Link copied.');
    });

  /** "Share" and, once open, the expiry choices or the new link. */
  const shareControls = (file: HubFile) =>
    sharing?.fileId !== file.id ? (
      <button disabled={busy} onClick={() => setSharing({ fileId: file.id, url: null })}>Share</button>
    ) : sharing.url === null ? (
      <span className="share-choices" role="group" aria-label={`Share ${file.name} for`}>
        <span className="muted">Public link for</span>
        {EXPIRY_CHOICES.map((choice) => (
          <button key={choice.label} disabled={busy} onClick={() => void onShare(file, choice.days)}>{choice.label}</button>
        ))}
        <button onClick={() => setSharing(null)}>Cancel</button>
      </span>
    ) : (
      <span className="share-choices">
        <input readOnly value={sharing.url} aria-label={`Public link to ${file.name}`} onFocus={(e) => e.target.select()} />
        <button disabled={busy} onClick={() => void copyLink(sharing.url ?? '')}>Copy link</button>
        <button onClick={() => setSharing(null)}>Done</button>
      </span>
    );

  const onDisconnect = async () => {
    setConfirmingDisconnect(false);
    if (succeeded(await run(() => disconnectGoogleDrive(token)))) await reload();
  };

  // "Add from Drive" needs a connected Drive and the picker's settings (operations, "Files and
  // Google Drive"); locally the files are on a disk, and the button is not shown.
  const canPick = drive !== null && drive.storage === 'google-drive' && drive.connected && config.pickerApiKey !== '' && config.googleProjectNumber !== '';

  const onAddFromDrive = async () => {
    const target = uploadFolder.trim().replace(/^\/+|\/+$/g, '');
    setNotice(null);
    const settings = await run(() => getDrivePicker(token));
    if (settings === undefined) return;
    if (settings === null) {
      setError('Google Drive is not connected.');
      return;
    }
    let picked: string[];
    try {
      picked = await pickFromDrive({ accessToken: settings.accessToken, apiKey: config.pickerApiKey, projectNumber: config.googleProjectNumber });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }
    if (picked.length === 0) return;
    const result = await run(() => addFromDrive(token, picked, target));
    if (result === undefined) return;
    const refused = [...result.userErrors, ...result.added.flatMap((a) => a.userErrors)];
    const added = result.added.reduce((sum, a) => sum + a.files.length, 0);
    setNotice(`Added ${added} file${added === 1 ? '' : 's'} from ${picked.length} picked in Google Drive.`);
    if (refused.length > 0) setError(refused.map((e) => e.message).join(' '));
    await reload();
  };

  const onScanDrive = async () => {
    setNotice(null);
    const result = await run(() => scanDrive(token));
    if (result === undefined) return;
    if (result.userErrors.length > 0) setError(result.userErrors.map((e) => e.message).join(' '));
    else setNotice(`Found ${result.added.length} new file${result.added.length === 1 ? '' : 's'} in Google Drive${result.skipped > 0 ? ` (${result.skipped} left out)` : ''}.`);
    await reload();
  };

  return (
    <main className="content">
      <h1>Files</h1>

      {drive !== null && (
        <section className="card" aria-label="Storage">
          {drive.storage === 'google-drive' ? (
            drive.connected ? (
              <div className="message">
                <span>
                  Google Drive connected{drive.account !== null && <> as <strong>{drive.account}</strong></>}
                  {drive.rootGranted && <span className="muted"> · the whole hub folder is granted</span>}
                </span>
                {drive.rootGranted && (
                  <button disabled={busy} onClick={() => void onScanDrive()}>Scan Drive</button>
                )}
                {confirmingDisconnect ? (
                  <>
                    <button className="danger" disabled={busy} onClick={() => void onDisconnect()}>Really disconnect</button>
                    <button onClick={() => setConfirmingDisconnect(false)}>Keep</button>
                  </>
                ) : (
                  <button disabled={busy} onClick={() => setConfirmingDisconnect(true)}>Disconnect</button>
                )}
              </div>
            ) : (
              <div className="message">
                <span>Google Drive is not connected: files cannot be stored yet.</span>
                {driveClientId === '' ? (
                  <span className="error">GOOGLE_DRIVE_CLIENT_ID is not set for the admin app.</span>
                ) : (
                  <button className="primary" disabled={busy} onClick={() => void startDriveConnect(driveClientId)}>
                    Connect Google Drive
                  </button>
                )}
              </div>
            )
          ) : (
            <span className="muted">Files are kept on this machine's disk (the local stand-in for Google Drive).</span>
          )}
          {drive.lastError !== null && <p className="error">Last error from Google: {drive.lastError}</p>}
        </section>
      )}

      {notice !== null && <p className="ok" role="status">{notice}</p>}
      {error !== null && <p className="error" role="alert">{error}</p>}

      <nav className="chips" aria-label="Folders">
        <button className={folder === null ? 'chip selected' : 'chip'} onClick={() => choose(null)}>All</button>
        {folders.map((f) => (
          <button key={f.name} className={folder === f.name ? 'chip selected' : 'chip'} onClick={() => choose(f.name)}>
            {f.name} <span className="muted">{f.fileCount}</span>
          </button>
        ))}
      </nav>

      {opened !== null && (
        <section className="card opened" aria-label="Opened file">
          <div className="message">
            <strong>{opened.file.name}</strong>
            <span className="muted">{opened.file.path} · {formatSize(opened.file.size)}</span>
          </div>
          {opened.url !== null && previewKind(opened.file.mediaType) === 'video' && <video src={opened.url} controls />}
          {opened.url !== null && previewKind(opened.file.mediaType) === 'image' && <img src={opened.url} alt={opened.file.name} />}
          {opened.url !== null && previewKind(opened.file.mediaType) === 'audio' && <audio src={opened.url} controls />}
          {previewKind(opened.file.mediaType) === null && <p className="muted">This kind of file cannot be shown here; download it.</p>}
          <div className="actions">
            <button disabled={busy} onClick={() => void onDownload(opened.file)}>Download</button>
            {shareControls(opened.file)}
            <button onClick={closeOpened}>Close</button>
          </div>
        </section>
      )}

      {page === null ? (
        <p className="muted">Loading…</p>
      ) : page.nodes.length === 0 ? (
        <p className="muted">No files {folder === null ? 'yet' : `in ${folder}`}.</p>
      ) : (
        <ul className="list">
          {page.nodes.map((file) => (
            <li key={file.id}>
              <div className="message">
                <span>{file.name}</span>
                <span className="muted">
                  {file.path} · {formatSize(file.size)} · {new Date(file.updatedAt).toLocaleString()}
                </span>
              </div>
              <div className="actions">
                <button disabled={busy} onClick={() => void open(file)}>Open</button>
                <button disabled={busy} onClick={() => void onDownload(file)}>Download</button>
                {shareControls(file)}
                {confirmingDelete === file.id ? (
                  <>
                    <button className="danger" disabled={busy} onClick={() => void onDelete(file)}>Really delete</button>
                    <button onClick={() => setConfirmingDelete(null)}>Keep</button>
                  </>
                ) : (
                  <button disabled={busy} onClick={() => setConfirmingDelete(file.id)}>Delete</button>
                )}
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

      <h2 id="upload">Upload</h2>
      <form className="upload" onSubmit={(e) => void onUpload(e)}>
        <input value={uploadFolder} onChange={(e) => setUploadFolder(e.target.value)} placeholder="Folder, e.g. documents/2026" aria-label="Upload to folder" />
        <input ref={fileInput} type="file" multiple aria-label="Files to upload" onChange={(e) => setChosen(Array.from(e.target.files ?? []))} />
        <button className="primary" disabled={busy || chosen.length === 0 || uploadFolder.trim() === ''}>Upload</button>
      </form>
      {canPick && (
        <p>
          <button disabled={busy || uploadFolder.trim() === ''} onClick={() => void onAddFromDrive()}>Add from Drive</button>{' '}
          <span className="muted">
            Files or folders you put into Google Drive yourself: pick them, and they join the folder above. Picking the hub's own
            folder (personal-hub) grants all of it.
          </span>
        </p>
      )}
      {progress !== null && <p className="muted" role="status">{progress}</p>}

      {deleted.length > 0 && (
        <>
          <h2>Recently deleted</h2>
          <p className="muted">Restorable for {RETENTION_DAYS} days, then removed for good.</p>
          <ul className="list">
            {deleted.map((file) => (
              <li key={file.id}>
                <div className="message">
                  <span>{file.name}</span>
                  <span className="muted">{file.path} · deleted {new Date(file.deletedAt ?? '').toLocaleString()}</span>
                </div>
                <div className="actions">
                  <button disabled={busy} onClick={() => void mutate(() => restoreFile(token, file.id))}>Restore</button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </main>
  );
}
