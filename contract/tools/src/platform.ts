// The platform as its labels describe it (contract/labels.md): read from the core
// composition (`docker compose config --format json`), apps' compositions and running
// containers (`docker inspect`). bin/diagram draws it; nothing here is drawn by hand.

export type Labels = Record<string, string>;

/** One container definition, whichever source it came from. */
export type Container = { project: string; service: string; image: string; labels: Labels; core: boolean; app?: boolean };

export type Zone = 'edge' | 'gateway' | 'client' | 'infrastructure';

/** A route of the proxy: the address it answers on and the container it sends to. */
export type Route = { address: string; target: string; checkedBy?: string };

/** A container of the platform's own (a zone label), not a service. */
export type Part = { name: string; zone: Zone; description: string; external: string[] };

/** A service: a container labelled `personal-hub.subgraph`, with its worker and migrations. */
export type Service = {
  name: string;
  platform: boolean;
  description: string;
  admin: boolean;
  public: boolean;
  tools: string[];
  reads: string[];
  writes: string[];
  publishes: string[];
  consumes: string[];
  external: string[];
  worker: boolean;
  migrate: boolean;
};

export type Platform = { parts: Part[]; services: Service[]; routes: Route[]; problems: string[] };

const ZONES: Zone[] = ['edge', 'gateway', 'client', 'infrastructure'];

/** The names of the outside services the contract lists (contract/labels.md). */
export const OUTSIDE_NAMES: Record<string, string> = {
  'google-drive': 'Google Drive',
  'google-login': 'Google sign-in',
  garmin: 'Garmin Connect',
  strava: 'Strava',
  'ride-with-gps': 'Ride with GPS',
  openstreetmap: 'OpenStreetMap',
  'cloudflare-r2': 'Cloudflare R2',
  'grafana-cloud': 'Grafana Cloud',
  'web-push': 'Browser push services',
  'lets-encrypt': "Let's Encrypt",
  'cloudflare-dns': 'Cloudflare DNS',
  gmail: 'Gmail',
  'web-feeds': 'Web feeds (RSS and Atom)',
  goodreads: 'Goodreads',
  youtube: 'YouTube',
  imdb: 'IMDb',
  myanimelist: 'MyAnimeList',
  mangaupdates: 'MangaUpdates',
  'myanimelist-account': 'MyAnimeList (account)',
  teletal: 'Teletál',
  'open-meteo': 'Open-Meteo',
  anthropic: 'Anthropic (Claude API)',
  steam: 'Steam',
  ncore: 'nCore',
};

export function outsideName(id: string): string {
  return OUTSIDE_NAMES[id] ?? id;
}

/** A comma-separated label as a list, spaces around items ignored, empty items dropped. */
export function list(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

type ComposeConfig = { name?: string; services?: Record<string, { image?: string; labels?: Labels | string[]; profiles?: string[] }> };

/** Labels as an object: Compose writes them as one, but a list (`key=value`) is accepted too. */
function labelsOf(labels: Labels | string[] | undefined): Labels {
  if (labels === undefined) return {};
  if (!Array.isArray(labels)) return labels;
  return Object.fromEntries(labels.map((entry) => [entry.slice(0, entry.indexOf('=')), entry.slice(entry.indexOf('=') + 1)]));
}

/** The containers of a composition, apps by their profile `apps`; one-off containers (profile `tools`) are left out. */
export function fromComposeConfig(config: ComposeConfig, core: boolean): Container[] {
  return Object.entries(config.services ?? {})
    .filter(([, service]) => !(service.profiles ?? []).includes('tools'))
    .map(([name, service]) => ({ project: config.name ?? '', service: name, image: service.image ?? '', labels: labelsOf(service.labels), core, app: (service.profiles ?? []).includes('apps') }));
}

type Inspected = { Name?: string; Config?: { Image?: string; Labels?: Labels | null } };

/** Running containers (`docker inspect`), by their Compose project and service. */
export function fromInspect(containers: Inspected[], platformProject: string): Container[] {
  return containers.map((container) => {
    const labels = container.Config?.Labels ?? {};
    const project = labels['com.docker.compose.project'] ?? '';
    return {
      project,
      service: labels['com.docker.compose.service'] ?? (container.Name ?? '').replace(/^\//, ''),
      image: container.Config?.Image ?? '',
      labels,
      core: project === platformProject,
    };
  });
}

/**
 * Traefik's rule as a short address: `Host(`admin.x`) && (Path(`/mcp`) || PathPrefix(`/a/`))`
 * gives `admin.x /mcp /a/…`; a regular expression is shown as `/…`, what a rule leaves out (`!Path(…)`) not.
 */
export function addressOf(rule: string): string {
  rule = rule.replace(/!\s*(Path|PathPrefix|PathRegexp)\(`[^`]*`\)/g, '');
  // The host's first name is enough to tell the addresses apart (admin, api, auth, share).
  const hosts = [...rule.matchAll(/Host\(`([^`]*)`\)/g)].map((m) => (m[1] ?? '').split('.')[0]);
  const paths = [...rule.matchAll(/(Path|PathPrefix|PathRegexp)\(`([^`]*)`\)/g)].map((m) => {
    if (m[1] === 'PathRegexp') return '/…';
    const [first = '', ...rest] = (m[2] ?? '').split('/').filter((part) => part !== '');
    return m[1] === 'PathPrefix' || rest.length > 0 ? `/${first}/…` : `/${first}`;
  });
  return [hosts.join(' '), ...paths].filter((part) => part !== '').join(' ');
}

/** The proxy's routes, from every container's Traefik labels; forward-auth checks named. */
export function routesOf(containers: Container[]): Route[] {
  const checkers = new Map<string, string>();
  for (const container of containers) {
    for (const [key, value] of Object.entries(container.labels)) {
      const match = /^traefik\.http\.middlewares\.([^.]+)\.forwardauth\.address$/.exec(key);
      if (match) checkers.set(match[1], new URL(value).hostname);
    }
  }
  const routes: Route[] = [];
  for (const container of containers) {
    if (container.labels['traefik.enable'] !== 'true') continue;
    for (const [key, value] of Object.entries(container.labels)) {
      const match = /^traefik\.http\.routers\.([^.]+)\.rule$/.exec(key);
      if (!match) continue;
      if (container.labels[`traefik.http.routers.${match[1]}.service`]?.endsWith('@internal')) continue;
      const checker = list(container.labels[`traefik.http.routers.${match[1]}.middlewares`])
        .map((middleware) => checkers.get(middleware.replace(/@.*$/, '')))
        .find((name) => name !== undefined);
      const route = { address: addressOf(value), target: container.service, ...(checker ? { checkedBy: checker } : {}) };
      if (!routes.some((r) => r.address === route.address && r.target === route.target)) routes.push(route);
    }
  }
  return routes.sort((a, b) => a.address.localeCompare(b.address));
}

/** The platform drawn from its containers: parts by zone, services by their labels. */
export function platformOf(containers: Container[]): Platform {
  const problems: string[] = [];
  // A container listed twice (core and running, or two running copies) counts once.
  const unique = new Map<string, Container>();
  for (const container of containers) {
    const key = `${container.project}/${container.service}`;
    if (!unique.has(key) || container.core) unique.set(key, container);
  }
  const all = [...unique.values()];
  const parts: Part[] = [];
  const services: Service[] = [];
  for (const container of all) {
    const labels = container.labels;
    const name = labels['personal-hub.subgraph'];
    if (name !== undefined) {
      const sibling = (suffix: string) => all.some((c) => c.project === container.project && c.service === `${container.service}-${suffix}`);
      services.push({
        name,
        platform: container.core && container.app !== true,
        description: labels['personal-hub.description'] ?? '',
        admin: labels['personal-hub.subgraph.admin'] !== undefined,
        public: labels['personal-hub.subgraph.public'] !== undefined,
        tools: list(labels['personal-hub.mcp-tools']),
        reads: list(labels['personal-hub.files.read']),
        writes: list(labels['personal-hub.files.write']),
        publishes: list(labels['personal-hub.events.publishes']),
        consumes: list(labels['personal-hub.events.consumes']),
        external: list(labels['personal-hub.external']),
        worker: sibling('worker'),
        migrate: sibling('migrate'),
      });
      continue;
    }
    const zone = labels['personal-hub.zone'];
    if (zone === undefined) continue;
    if (!ZONES.includes(zone as Zone)) {
      problems.push(`${container.service}: personal-hub.zone=${zone} is not one of ${ZONES.join(', ')}`);
      continue;
    }
    parts.push({
      name: container.service,
      zone: zone as Zone,
      description: labels['personal-hub.description'] ?? '',
      external: list(labels['personal-hub.external']),
    });
  }
  // A service known from the core composition and also seen running counts once, as the core's.
  const named = new Map<string, Service>();
  for (const service of services) if (!named.has(service.name) || service.platform) named.set(service.name, service);
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  return { parts: parts.sort(byName), services: [...named.values()].sort(byName), routes: routesOf(all), problems };
}
