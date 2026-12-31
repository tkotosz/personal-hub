// contract-tools: `compose` composes the gateways' supergraphs from the running services, has the
// schema registry check them and writes them when it may; `check` has the registry check the new
// subgraphs of services before they are deployed (bin/check-deploy); `queries` tries the public API's
// saved queries on services' public schemas (bin/check-public-queries); `verify` checks every running
// service against the service contract; `diagram` draws the platform from its labels.
// `compose` and `verify` read the services from a JSON file that bin/compose-schema writes from
// Docker labels; `diagram` reads what bin/diagram collects with Docker.
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { collectCatalog, type ConnectionsFile } from './connections.ts';
import { compose, composeSdls, type Composition } from './compose.ts';
import { page } from './diagram.ts';
import type { Binding } from './labels.ts';
import { fromComposeConfig, fromInspect, platformOf, type Container } from './platform.ts';
import { brokenQueries } from './queries.ts';
import {
  adminMcpOperationsIn,
  operationsIn,
  policyOf,
  Registry,
  RegistryUnavailable,
  replaced,
  report,
  type CandidateApi,
  type CheckRequest,
  type KnownOperation,
  type Subgraph,
} from './registry.ts';
import { fetchConnectionsFile, fetchToolFile, readSubgraphs, type Variant } from './subgraphs.ts';
import { verifyService } from './verify.ts';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    subgraphs: { type: 'string', default: '/work/subgraphs.json' },
    out: { type: 'string', default: '/work/supergraph' },
    'tools-out': { type: 'string', default: '/work/mcp-tools' },
    'connections-out': { type: 'string', default: '/work/connections' },
    bindings: { type: 'string', default: '/work/bindings.json' },
    diagram: { type: 'string', default: '/work/diagram' },
    source: { type: 'string', default: 'the local platform' },
    // the schema registry (compose, check): its address, the registered public operations, and
    // what to do with breaking changes this once
    registry: { type: 'string', default: process.env.SCHEMAS_URL ?? 'http://schemas:8080' },
    'public-operations': { type: 'string', default: '/operations/public' },
    'admin-mcp-manifest': { type: 'string', default: process.env.ADMIN_MCP_REGISTRY_MANIFEST || undefined },
    'accept-breaking': { type: 'boolean', default: false },
    'without-registry': { type: 'boolean', default: false },
    // check: the services that change, separated by commas, and a folder with each one's new files
    // (<name>/schema/*.graphql, <name>/mcp-tools/*.graphql); queries: that folder, every service in it
    service: { type: 'string' },
    candidate: { type: 'string', default: '/candidate' },
  },
});
const command = positionals[0];
const variants: Variant[] = ['admin', 'public'];
const subgraphs = command === 'diagram' || command === 'check' || command === 'queries' ? [] : await readSubgraphs(values.subgraphs);
const registry = new Registry(values.registry, process.env.OWNER_TOKEN ?? '');
const knownAdminMcpOperations = () => adminMcpOperationsIn(
  values['admin-mcp-manifest'] ?? '/work/admin-mcp/manifest.json',
  values['admin-mcp-manifest'] !== undefined,
);
// Breaking changes go live only when accepted: this once (--accept-breaking), or always where
// SCHEMA_BREAKING_CHANGES=accept (compose.yaml, locally, where services come and go).
const acceptBreaking = values['accept-breaking'] || policyOf(process.env.SCHEMA_BREAKING_CHANGES) === 'accept';

/**
 * Has the registry check a candidate; prints what it found. False when the candidate may not go live
 * (refused, or no registry to ask).
 */
async function checked(request: CheckRequest): Promise<boolean> {
  try {
    const answer = await registry.check(request);
    // A refusal goes to the error output as a whole, so its lines stay together with the hint.
    const print = answer.outcome === 'refused' ? console.error : console.log;
    for (const line of report(answer, request.kind)) print(line);
    if (answer.outcome !== 'refused') return true;
    console.error(
      request.kind === 'compose'
        ? 'Nothing was written; the gateways keep the live API. Fix the service, or publish the change on purpose: bin/compose-schema --accept-breaking'
        : `The deploy of ${request.service} would break the live API. Fix it, or deploy the change on purpose (accept breaking changes).`,
    );
    return false;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      error instanceof RegistryUnavailable
        ? `The schema registry did not answer (${message}). Nothing was written. Without it: bin/compose-schema --without-registry`
        : message,
    );
    return false;
  }
}

if (command === 'diagram') {
  // bin/diagram's files: core.json (the core composition), running.json (docker inspect of the
  // apps' running containers), apps/*.json (compositions of apps given with --app).
  const folder = values.diagram;
  const core = JSON.parse(await readFile(`${folder}/core.json`, 'utf8')) as { name?: string };
  const platformProject = core.name ?? '';
  const containers: Container[] = [...fromComposeConfig(core, true)];
  const running = await readFile(`${folder}/running.json`, 'utf8').catch(() => '[]');
  containers.push(...fromInspect(JSON.parse(running.trim() === '' ? '[]' : running), platformProject));
  const apps = await readdir(`${folder}/apps`).catch(() => [] as string[]);
  for (const file of apps.filter((f) => f.endsWith('.json')).sort()) {
    containers.push(...fromComposeConfig(JSON.parse(await readFile(`${folder}/apps/${file}`, 'utf8')), false));
  }
  const platform = platformOf(containers);
  const generatedAt = new Date().toISOString().replace('T', ' ').replace(/\..*$/, ' UTC');
  await writeFile(`${folder}/index.html.tmp`, page(platform, values.source, generatedAt));
  await rename(`${folder}/index.html.tmp`, `${folder}/index.html`);
  for (const problem of platform.problems) console.error(problem);
  console.log(`drew ${platform.services.length} services and ${platform.parts.length} other containers`);
} else if (command === 'compose') {
  // Compose every variant and have the registry check them first; write only when all of them
  // composed and the registry let them go live, so a failure leaves the gateways on the last
  // working supergraphs.
  const results = new Map<Variant, Composition | null>();
  for (const variant of variants) {
    const members = subgraphs.filter((s) => s[variant] !== undefined);
    try {
      results.set(variant, members.length === 0 ? null : await compose(members, variant));
    } catch (error) {
      console.error(`${error instanceof Error ? error.message : String(error)}\nNothing was written; the gateways keep the last working supergraphs.`);
      process.exit(1);
    }
    console.log(`composed ${variant}: ${members.map((s) => s.name).join(', ') || '(no services)'}`);
  }
  // The services' MCP tool files, read now: the registry checks them against the new API, and they
  // are written below. A service whose file cannot be fetched has no tools this time
  // (contract-verify fails it).
  const tools = new Map<Variant, Map<string, string>>();
  for (const variant of variants) {
    const files = new Map<string, string>();
    for (const service of subgraphs.filter((s) => s.mcpTools.includes(variant) && s[variant] !== undefined)) {
      try {
        files.set(service.name, await fetchToolFile(service, variant));
      } catch (error) {
        console.error(`${service.name}: no ${variant} MCP tools: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    tools.set(variant, files);
  }
  if (values['without-registry']) {
    console.log('schemas: not asked (--without-registry): nothing was checked or recorded');
  } else {
    const operations: KnownOperation[] = [
      ...variants.flatMap((variant) =>
        [...(tools.get(variant) ?? new Map<string, string>())].map(([service, document]) => ({ variant, source: `mcp-tools/${service}.graphql`, document })),
      ),
      ...(await operationsIn(values['public-operations'], 'public', 'public-operations')),
      ...(await knownAdminMcpOperations()),
    ];
    const candidate = (variant: Variant): CandidateApi => {
      const result = results.get(variant) ?? null;
      return result === null ? null : { apiSchema: result.publicSdl, subgraphs: result.subgraphs };
    };
    const allowed = await checked({
      kind: 'compose',
      service: null,
      publish: true,
      acceptBreaking,
      variants: { admin: candidate('admin'), public: candidate('public') },
      operations,
    });
    if (!allowed) process.exit(1);
  }
  for (const [variant, result] of results) {
    const target = `${values.out}/${variant}.graphql`;
    if (result === null) {
      // No service offers this variant: the gateway falls back to its no-services schema.
      await rm(target, { force: true });
      await rm(`${values.out}/${variant}.schema.graphql`, { force: true });
      continue;
    }
    // Written next to the target and renamed, so a gateway never reads a half-written file.
    await writeFile(`${target}.tmp`, result.supergraphSdl);
    await rename(`${target}.tmp`, target);
    // The API as clients see it (without federation details), for reading and tools.
    await writeFile(`${values.out}/${variant}.schema.graphql`, result.publicSdl);
  }
  // The tool files, one folder per variant, written whole and swapped in: a gateway reads the
  // folder at start (bin/compose-schema restarts it when the files changed).
  for (const variant of variants) {
    const folder = `${values['tools-out']}/${variant}`;
    await rm(`${folder}.new`, { recursive: true, force: true });
    await mkdir(`${folder}.new`, { recursive: true });
    for (const [service, text] of tools.get(variant) ?? new Map<string, string>()) {
      await writeFile(`${folder}.new/${service}.graphql`, text);
    }
    await rm(folder, { recursive: true, force: true });
    await rename(`${folder}.new`, folder);
    console.log(`MCP tools ${variant}: ${subgraphs.filter((s) => s.mcpTools.includes(variant) && s[variant] !== undefined).map((s) => s.name).join(', ') || '(none)'}`);
  }
  // The services' connections.yaml files, collected into the catalog the connections service
  // reads (contract/connections.md); written whole and swapped in. A file that cannot be
  // fetched is a problem in the catalog (contract-verify fails the service).
  const files: ConnectionsFile[] = [];
  const unreachable: string[] = [];
  for (const service of subgraphs.filter((s) => s.connections)) {
    try {
      files.push({ service: service.name, text: await fetchConnectionsFile(service) });
    } catch (error) {
      unreachable.push(`${service.name}: no connections.yaml: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const catalog = collectCatalog(files);
  catalog.problems.unshift(...unreachable);
  await mkdir(values['connections-out'], { recursive: true });
  await writeFile(`${values['connections-out']}/catalog.json.tmp`, `${JSON.stringify(catalog, null, 2)}\n`);
  await rename(`${values['connections-out']}/catalog.json.tmp`, `${values['connections-out']}/catalog.json`);
  for (const problem of catalog.problems) console.error(`connections: ${problem}`);
  console.log(`connections: ${Object.keys(catalog.providers).join(', ') || '(no providers)'}; needs of ${Object.keys(catalog.needs).join(', ') || '(none)'}`);
} else if (command === 'check') {
  // Before a deploy (bin/check-deploy): the new subgraphs of the services that
  // change, composed with the live ones of the others (from the registry), and checked with the tool
  // files collected from the running services (theirs replaced by their new ones) and the registered
  // operations. All at once: a change that spans two services is judged as a whole. Nothing is written
  // or published.
  const services = (values.service ?? '').split(',').filter((name) => name !== '');
  if (services.length === 0 || services.some((name) => !/^[a-z][a-z0-9-]*$/.test(name))) {
    console.error('usage: contract-tools check --service <name>[,<name>…] (their files in --candidate: <name>/schema/*.graphql, <name>/mcp-tools/*.graphql)');
    process.exit(2);
  }
  const fileOf = (service: string, path: string) => readFile(`${values.candidate}/${service}/${path}`, 'utf8').catch(() => null);
  let live;
  try {
    live = await registry.live();
  } catch (error) {
    console.error(`The schema registry did not answer: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  const apis = {} as Record<Variant, CandidateApi>;
  const operations: KnownOperation[] = [];
  for (const variant of variants) {
    const changed: Subgraph[] = [];
    for (const service of services) {
      const sdl = await fileOf(service, `schema/${variant}.graphql`);
      if (sdl !== null) changed.push({ service, sdl });
      else if (variant === 'admin') {
        console.error(`${service}: no schema/admin.graphql in the files given`);
        process.exit(2);
      }
    }
    const members = replaced(live[variant]?.subgraphs ?? [], services, changed);
    try {
      // The address of each part does not matter: nothing is written.
      const result = members.length === 0 ? null : composeSdls(members.map((m) => ({ ...m, url: `http://${m.service}` })), variant);
      apis[variant] = result === null ? null : { apiSchema: result.publicSdl, subgraphs: result.subgraphs };
    } catch (error) {
      console.error(`${error instanceof Error ? error.message : String(error)}\nThe deploy of ${services.join(', ')} would not compose with the live services.`);
      process.exit(1);
    }
    const theirs = services.map((service) => `mcp-tools/${service}.graphql`);
    operations.push(...(await operationsIn(`${values['tools-out']}/${variant}`, variant, 'mcp-tools')).filter((o) => !theirs.includes(o.source)));
    for (const service of services) {
      const tools = await fileOf(service, `mcp-tools/${variant}.graphql`);
      if (tools !== null) operations.push({ variant, source: `mcp-tools/${service}.graphql`, document: tools });
    }
  }
  operations.push(...(await operationsIn(values['public-operations'], 'public', 'public-operations')));
  operations.push(...(await knownAdminMcpOperations()));
  if (live.admin === null && live.public === null) console.log('schemas: no live version yet, nothing to compare with');
  const allowed = await checked({ kind: 'deploy', service: services.join(', '), publish: false, acceptBreaking, variants: apis, operations });
  process.exitCode = allowed ? 0 : 1;
} else if (command === 'queries') {
  // In a pull request (bin/check-public-queries): nothing runs, so every public schema comes from its image.
  const services = (await readdir(values.candidate)).sort();
  const sdls = await Promise.all(
    services.map(async (service) => ({ service, url: `http://${service}`, sdl: await readFile(`${values.candidate}/${service}/schema/public.graphql`, 'utf8') })),
  );
  const queries = await operationsIn(values['public-operations'], 'public', 'public-operations');
  const broken = brokenQueries(sdls.length === 0 ? null : composeSdls(sdls, 'public').publicSdl, queries);
  for (const { source, message } of broken) console.error(`${source}: ${message}`);
  console.log(`tried ${queries.length} saved queries on the public schemas of ${services.join(', ') || '(no service)'}: ${broken.length === 0 ? 'all are valid' : `${new Set(broken.map((b) => b.source)).size} not valid`}`);
  process.exitCode = broken.length === 0 ? 0 : 1;
} else if (command === 'verify') {
  let failed = false;
  // The broker's bindings (bin/compose-schema writes them); without them that check is skipped.
  const bindings = await readFile(values.bindings, 'utf8')
    .then((text) => JSON.parse(text) as Binding[])
    .catch(() => undefined);
  if (bindings === undefined) console.log('note: no broker bindings read; consumed events are not compared with them');
  for (const service of subgraphs) {
    for (const check of await verifyService(service, bindings)) {
      console.log(`${check.ok ? 'ok  ' : 'FAIL'} ${service.name}: ${check.name}${check.detail ? `\n       ${check.detail}` : ''}`);
      failed ||= !check.ok;
    }
  }
  if (subgraphs.length === 0) console.log('no running services to verify');
  process.exitCode = failed ? 1 : 0;
} else {
  console.error('usage: contract-tools compose | check | queries | verify | diagram');
  process.exitCode = 2;
}
