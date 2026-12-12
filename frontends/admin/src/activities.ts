import { graphql, type UserError } from './api.ts';

/** One of the owner's activities, from the activities service. */
export type Activity = {
  id: string;
  source: 'GARMIN' | 'STRAVA_EXPORT';
  sport: string;
  startedAt: string;
  durationSeconds: number;
  distanceMeters: number;
  elevationGainMeters: number | null;
  name: string;
  description: string;
  filePath: string | null;
  file: { id: string } | null;
  pendingTitlePushes: { target: string; attempts: number; nextAttemptAt: string | null; lastError: string | null }[];
};

export type ActivityPage = {
  nodes: Activity[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  totalCount: number;
};

export type ActivityFilter = { from: string | null; to: string | null; sport: string | null };

export type GarminConnection = {
  keySet: boolean;
  keyExpiresAt: string | null;
  lastSyncAt: string | null;
  lastSyncAdded: number | null;
  lastSyncRenamed: number | null;
  lastSyncError: string | null;
};

/** Where names and descriptions are kept the same as the hub's: strava, ridewithgps. */
export type TitleTarget = { name: string; configured: boolean; connected: boolean };

type Payload<K extends string, T> = { [key in K]: T | null } & { userErrors: UserError[] };

const FIELDS =
  'id source sport startedAt durationSeconds distanceMeters elevationGainMeters name description filePath file { id } ' +
  'pendingTitlePushes { target attempts nextAttemptAt lastError }';
const GARMIN = 'keySet keyExpiresAt lastSyncAt lastSyncAdded lastSyncRenamed lastSyncError';
const TARGET = 'name configured connected';

/** Newest first; `from` and `to` are dates (YYYY-MM-DD), `to` exclusive. */
export async function listActivities(token: string, filter: ActivityFilter, after: string | null): Promise<ActivityPage> {
  const data = await graphql<{ activities: ActivityPage }>(
    token,
    `query Activities($after: String, $from: DateTime, $to: DateTime, $sport: String) {
      activities(first: 30, after: $after, from: $from, to: $to, sport: $sport) {
        nodes { ${FIELDS} } pageInfo { hasNextPage endCursor } totalCount
      }
    }`,
    {
      after,
      from: filter.from === null ? null : `${filter.from}T00:00:00Z`,
      to: filter.to === null ? null : `${filter.to}T00:00:00Z`,
      sport: filter.sport,
    },
  );
  return data.activities;
}

export async function getActivity(token: string, id: string): Promise<Activity | null> {
  const data = await graphql<{ activity: Activity | null }>(token, `query Activity($id: ID!) { activity(id: $id) { ${FIELDS} } }`, { id });
  return data.activity;
}

export async function renameActivity(token: string, id: string, name: string, description: string): Promise<Payload<'activity', Activity>> {
  const data = await graphql<{ renameActivity: Payload<'activity', Activity> }>(
    token,
    `mutation RenameActivity($id: ID!, $name: String!, $description: String) {
      renameActivity(input: { id: $id, name: $name, description: $description }) { activity { ${FIELDS} } userErrors { path code message } }
    }`,
    { id, name, description },
  );
  return data.renameActivity;
}

/** The Garmin connection and the title targets, for the screen's top. */
export async function getConnections(token: string): Promise<{ garminConnection: GarminConnection; titleTargets: TitleTarget[] }> {
  return graphql(token, `query Connections { garminConnection { ${GARMIN} } titleTargets { ${TARGET} } }`);
}

export async function setGarminKey(token: string, key: string, expiresAt: string | null): Promise<Payload<'garminConnection', GarminConnection>> {
  const data = await graphql<{ setGarminKey: Payload<'garminConnection', GarminConnection> }>(
    token,
    `mutation SetGarminKey($key: String!, $expiresAt: DateTime) {
      setGarminKey(input: { key: $key, expiresAt: $expiresAt }) { garminConnection { ${GARMIN} } userErrors { path code message } }
    }`,
    { key, expiresAt: expiresAt === null ? null : `${expiresAt}T00:00:00Z` },
  );
  return data.setGarminKey;
}

type JobPayload = { started: boolean; userErrors: UserError[] };

export async function syncActivities(token: string): Promise<JobPayload> {
  const data = await graphql<{ syncActivities: JobPayload }>(token, 'mutation SyncActivities { syncActivities { started userErrors { path code message } } }');
  return data.syncActivities;
}

/** Starts importing a Strava export ZIP already uploaded to the hub's files (its path there). */
export async function importStravaExport(token: string, path: string): Promise<JobPayload> {
  const data = await graphql<{ importStravaExport: JobPayload }>(
    token,
    'mutation ImportStravaExport($path: String!) { importStravaExport(path: $path) { started userErrors { path code message } } }',
    { path },
  );
  return data.importStravaExport;
}

export async function titleTargetAuthorizeUrl(token: string, target: string, redirectUri: string, state: string): Promise<string | null> {
  const data = await graphql<{ titleTargetAuthorizeUrl: string | null }>(
    token,
    'query AuthorizeUrl($target: String!, $redirectUri: String!, $state: String!) { titleTargetAuthorizeUrl(target: $target, redirectUri: $redirectUri, state: $state) }',
    { target, redirectUri, state },
  );
  return data.titleTargetAuthorizeUrl;
}

export async function connectTitleTarget(token: string, target: string, code: string, redirectUri: string): Promise<Payload<'titleTarget', TitleTarget>> {
  const data = await graphql<{ connectTitleTarget: Payload<'titleTarget', TitleTarget> }>(
    token,
    `mutation ConnectTitleTarget($target: String!, $code: String!, $redirectUri: String!) {
      connectTitleTarget(input: { target: $target, code: $code, redirectUri: $redirectUri }) { titleTarget { ${TARGET} } userErrors { path code message } }
    }`,
    { target, code, redirectUri },
  );
  return data.connectTitleTarget;
}

export async function disconnectTitleTarget(token: string, target: string): Promise<Payload<'titleTarget', TitleTarget>> {
  const data = await graphql<{ disconnectTitleTarget: Payload<'titleTarget', TitleTarget> }>(
    token,
    `mutation DisconnectTitleTarget($target: String!) { disconnectTitleTarget(target: $target) { titleTarget { ${TARGET} } userErrors { path code message } } }`,
    { target },
  );
  return data.disconnectTitleTarget;
}

export const TARGET_LABEL: Record<string, string> = { strava: 'Strava', ridewithgps: 'Ride with GPS' };

/** 42.3 km, 1:05:12, 340 m: the screen's units (the API is SI). */
export const km = (meters: number) => `${(meters / 1000).toFixed(1)} km`;
export const duration = (seconds: number) => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};
