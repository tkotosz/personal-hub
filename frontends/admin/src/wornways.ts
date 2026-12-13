import { graphql, type UserError } from './api.ts';

/** A replay video of the owner's activities, rendered on the server (the wornways service). */
export type Video = {
  id: string;
  title: string;
  preset: string | null;
  settings: { name: string; value: string }[];
  width: number;
  height: number;
  durationSeconds: number;
  activityCount: number;
  sizeBytes: number;
  file: { id: string };
  shareUrl: string | null;
  createdAt: string;
  deletedAt: string | null;
};

export type RenderState = 'QUEUED' | 'RUNNING' | 'DONE' | 'FAILED' | 'CANCELLED';

export type Render = {
  id: string;
  state: RenderState;
  title: string;
  phase: string | null;
  progress: number;
  queuePosition: number | null;
  error: string | null;
  video: { id: string } | null;
  createdAt: string;
  finishedAt: string | null;
};

export type Library = { activityCount: number; lastSyncAt: string | null; lastSyncError: string | null };

type Page<T> = { nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null }; totalCount: number };

export type RenderRequest = {
  title?: string;
  preset?: string;
  from?: string;
  to?: string;
  sports?: string[];
  durationSeconds?: number;
  size?: string;
  settings?: { name: string; value: string }[];
  share?: boolean;
};

/** The presets the CLI offers (docs/render-settings.md in Wornways). */
export const PRESETS: { name: string; label: string; help: string }[] = [
  { name: 'recap', label: 'Recap', help: 'activities in date order, home framed, then the totals' },
  { name: 'all-at-once', label: 'All at once', help: 'every activity starts together, at its real pace' },
  { name: 'multiday-trip', label: 'Multi-day trip', help: 'one day after another, the camera following' },
  { name: 'highlight', label: 'Highlight', help: 'one activity, 15 s, the camera following' },
];

export const SIZES: { name: string; label: string }[] = [
  { name: 'story', label: 'Story 1080×1920' },
  { name: 'square', label: 'Square 1080×1080' },
  { name: 'landscape', label: 'Landscape 1920×1080' },
];

const VIDEO = 'id title preset settings { name value } width height durationSeconds activityCount sizeBytes file { id } shareUrl createdAt deletedAt';
const RENDER = 'id state title phase progress queuePosition error video { id } createdAt finishedAt';
const PAGE = 'pageInfo { hasNextPage endCursor } totalCount';

export async function listVideos(token: string, after: string | null): Promise<Page<Video>> {
  const data = await graphql<{ videos: Page<Video> }>(
    token,
    `query Videos($after: String) { videos(first: 20, after: $after) { nodes { ${VIDEO} } ${PAGE} } }`,
    { after },
  );
  return data.videos;
}

export async function listDeletedVideos(token: string): Promise<Page<Video>> {
  const data = await graphql<{ deletedVideos: Page<Video> }>(
    token,
    `query DeletedVideos { deletedVideos(first: 50) { nodes { ${VIDEO} } ${PAGE} } }`,
  );
  return data.deletedVideos;
}

export async function getVideo(token: string, id: string): Promise<Video | null> {
  const data = await graphql<{ video: Video | null }>(token, `query Video($id: ID!) { video(id: $id) { ${VIDEO} } }`, { id });
  return data.video;
}

export async function listRenders(token: string): Promise<Render[]> {
  const data = await graphql<{ renders: Page<Render> }>(token, `query Renders { renders(first: 10) { nodes { ${RENDER} } } }`);
  return data.renders.nodes;
}

export async function getLibrary(token: string): Promise<Library> {
  const data = await graphql<{ library: Library }>(token, 'query Library { library { activityCount lastSyncAt lastSyncError } }');
  return data.library;
}

export async function syncLibrary(token: string): Promise<{ userErrors: UserError[] }> {
  const data = await graphql<{ syncLibrary: { userErrors: UserError[] } }>(
    token,
    'mutation SyncLibrary { syncLibrary { userErrors { path code message } } }',
  );
  return data.syncLibrary;
}

export async function renderVideo(token: string, input: RenderRequest): Promise<{ render: Render | null; userErrors: UserError[] }> {
  const data = await graphql<{ renderVideo: { render: Render | null; userErrors: UserError[] } }>(
    token,
    `mutation RenderVideo($input: RenderVideoInput!) { renderVideo(input: $input) { render { ${RENDER} } userErrors { path code message } } }`,
    { input },
  );
  return data.renderVideo;
}

export async function cancelRender(token: string, id: string): Promise<{ userErrors: UserError[] }> {
  const data = await graphql<{ cancelRender: { userErrors: UserError[] } }>(
    token,
    'mutation CancelRender($id: ID!) { cancelRender(id: $id) { userErrors { path code message } } }',
    { id },
  );
  return data.cancelRender;
}

type VideoPayload = { video: Video | null; userErrors: UserError[] };

async function videoMutation(token: string, name: 'deleteVideo' | 'restoreVideo', id: string): Promise<VideoPayload> {
  const operation = name[0]!.toUpperCase() + name.slice(1);
  const data = await graphql<Record<string, VideoPayload>>(
    token,
    `mutation ${operation}($id: ID!) { ${name}(id: $id) { video { ${VIDEO} } userErrors { path code message } } }`,
    { id },
  );
  return data[name]!;
}

export const deleteVideo = (token: string, id: string) => videoMutation(token, 'deleteVideo', id);
export const restoreVideo = (token: string, id: string) => videoMutation(token, 'restoreVideo', id);

/** "name=value" lines → settings; empty lines are skipped. */
export function parseSettingLines(text: string): { name: string; value: string }[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => {
      const at = line.indexOf('=');
      return at < 0 ? { name: line.replace(/^--/, ''), value: 'true' } : { name: line.slice(0, at).trim().replace(/^--/, ''), value: line.slice(at + 1).trim() };
    });
}

/** 18.2 → "18 s", 75 → "1:15". */
export function videoLength(seconds: number): string {
  const s = Math.round(seconds);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
