import { graphql, NotAllowed, SessionExpired, type UserError } from './api.ts';

/** A file in the platform's files service (contract/files.md). */
export type HubFile = {
  id: string;
  path: string;
  folder: string;
  name: string;
  size: number;
  mediaType: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
};

export type FilePage = {
  nodes: HubFile[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  totalCount: number;
};

export type Folder = { name: string; fileCount: number; size: number };

export type DriveConnection = {
  storage: 'google-drive' | 'local-disk' | string;
  connected: boolean;
  account: string | null;
  connectedAt: string | null;
  lastError: string | null;
  rootGranted: boolean;
};

type FilePayload = { file: HubFile | null; userErrors: UserError[] };
type DrivePayload = { drive: DriveConnection | null; userErrors: UserError[] };

const FIELDS = 'id path folder name size mediaType createdAt updatedAt deletedAt';
const PAGE = `nodes { ${FIELDS} } pageInfo { hasNextPage endCursor } totalCount`;
const DRIVE = 'storage connected account connectedAt lastError rootGranted';

export async function listFolders(token: string): Promise<Folder[]> {
  return (await graphql<{ folders: Folder[] }>(token, 'query Folders { folders { name fileCount size } }')).folders;
}

/** Newest first; deleted files are left out. */
export async function listFiles(token: string, folder: string | null, after: string | null): Promise<FilePage> {
  const data = await graphql<{ files: FilePage }>(
    token,
    `query Files($folder: String, $after: String) { files(folder: $folder, first: 50, after: $after) { ${PAGE} } }`,
    { folder, after },
  );
  return data.files;
}

/** Soft-deleted files, restorable for 30 days. */
export async function listDeletedFiles(token: string): Promise<FilePage> {
  return (await graphql<{ deletedFiles: FilePage }>(token, `query DeletedFiles { deletedFiles(first: 100) { ${PAGE} } }`)).deletedFiles;
}

export async function getFile(token: string, id: string): Promise<HubFile | null> {
  return (await graphql<{ file: HubFile | null }>(token, `query File($id: ID!) { file(id: $id) { ${FIELDS} } }`, { id })).file;
}

const fileMutation = async (token: string, name: 'deleteFile' | 'restoreFile', id: string): Promise<FilePayload> => {
  const operation = `${name[0].toUpperCase()}${name.slice(1)}`;
  const data = await graphql<Record<string, FilePayload>>(
    token,
    `mutation ${operation}($id: ID!) { ${name}(id: $id) { file { ${FIELDS} } userErrors { path code message } } }`,
    { id },
  );
  return data[name];
};

export const deleteFile = (token: string, id: string) => fileMutation(token, 'deleteFile', id);
export const restoreFile = (token: string, id: string) => fileMutation(token, 'restoreFile', id);

export async function getDrive(token: string): Promise<DriveConnection> {
  return (await graphql<{ drive: DriveConnection }>(token, `query Drive { drive { ${DRIVE} } }`)).drive;
}

export async function connectGoogleDrive(token: string, code: string, redirectUri: string, codeVerifier: string): Promise<DrivePayload> {
  const data = await graphql<{ connectGoogleDrive: DrivePayload }>(
    token,
    `mutation ConnectGoogleDrive($code: String!, $redirectUri: String!, $codeVerifier: String!) {
      connectGoogleDrive(code: $code, redirectUri: $redirectUri, codeVerifier: $codeVerifier) { drive { ${DRIVE} } userErrors { path code message } }
    }`,
    { code, redirectUri, codeVerifier },
  );
  return data.connectGoogleDrive;
}

/** What Google's file picker needs from the files service: a short-lived drive.file token; null unless Drive is connected. */
export async function getDrivePicker(token: string): Promise<{ accessToken: string; expiresAt: string } | null> {
  return (await graphql<{ drivePicker: { accessToken: string; expiresAt: string } | null }>(token, 'query DrivePicker { drivePicker { accessToken expiresAt } }')).drivePicker;
}

export type AddedFromDrive = { driveFileId: string; files: HubFile[]; userErrors: UserError[] };

/** Records the Drive files picked in the picker in a directory of the hub. */
export async function addFromDrive(token: string, driveFileIds: string[], directory: string): Promise<{ added: AddedFromDrive[]; userErrors: UserError[] }> {
  const data = await graphql<{ addFromDrive: { added: AddedFromDrive[]; userErrors: UserError[] } }>(
    token,
    `mutation AddFromDrive($ids: [ID!]!, $directory: String!) {
      addFromDrive(driveFileIds: $ids, directory: $directory) { added { driveFileId files { ${FIELDS} } userErrors { path code message } } userErrors { path code message } }
    }`,
    { ids: driveFileIds, directory },
  );
  return data.addFromDrive;
}

/** Registers files added by hand in the hub's Drive folders (once its root folder is granted). */
export async function scanDrive(token: string): Promise<{ added: HubFile[]; skipped: number; userErrors: UserError[] }> {
  const data = await graphql<{ scanDrive: { added: HubFile[]; skipped: number; userErrors: UserError[] } }>(
    token,
    `mutation ScanDrive { scanDrive { added { ${FIELDS} } skipped userErrors { path code message } } }`,
  );
  return data.scanDrive;
}

export async function disconnectGoogleDrive(token: string): Promise<DrivePayload> {
  const data = await graphql<{ disconnectGoogleDrive: DrivePayload }>(
    token,
    `mutation DisconnectGoogleDrive { disconnectGoogleDrive { drive { ${DRIVE} } userErrors { path code message } } }`,
  );
  return data.disconnectGoogleDrive;
}

/** `wornways/videos/a b.mp4` → `wornways/videos/a%20b.mp4`: each segment encoded, the slashes kept. */
export function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

/** The files service's error answer (`{ error, message }`), or the HTTP status. */
async function failure(response: Response): Promise<Error> {
  if (response.status === 401) return new SessionExpired();
  if (response.status === 403) {
    const body = (await response.json().catch(() => null)) as { error?: string; message?: string } | null;
    // login-check refuses another account; files refuses a folder: both are 403.
    return body?.message !== undefined ? new Error(body.message) : new NotAllowed();
  }
  const body = (await response.json().catch(() => null)) as { message?: string } | null;
  return new Error(body?.message ?? `HTTP ${response.status}`);
}

/**
 * Uploads one file to `path` through the file route (the proxy asks login-check first, then
 * hands the request to the files service). XMLHttpRequest rather than fetch: it reports upload
 * progress, and the browser streams the file from disk either way.
 */
export function uploadFile(token: string, path: string, file: File, onProgress: (fraction: number) => void): Promise<HubFile> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('PUT', `/files/${encodePath(path)}`);
    request.setRequestHeader('authorization', `Bearer ${token}`);
    request.setRequestHeader('content-type', file.type === '' ? 'application/octet-stream' : file.type);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    request.onerror = () => reject(new Error('Upload failed: no connection'));
    request.onload = () => {
      if (request.status === 200 || request.status === 201) {
        resolve(JSON.parse(request.responseText) as HubFile);
        return;
      }
      void failure(new Response(request.responseText, { status: request.status })).then(reject);
    };
    request.send(file);
  });
}

/** The file's bytes, through the file route, as a blob (to play, show or save). */
export async function downloadFile(token: string, id: string): Promise<Blob> {
  const response = await fetch(`/ids/${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${token}` } });
  if (!response.ok) throw await failure(response);
  return response.blob();
}

/** 3165708 → "3.0 MB". */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

/** What the browser can show in the page itself. */
export function previewKind(mediaType: string): 'video' | 'image' | 'audio' | null {
  if (mediaType.startsWith('video/')) return 'video';
  if (mediaType.startsWith('image/')) return 'image';
  if (mediaType.startsWith('audio/')) return 'audio';
  return null;
}
