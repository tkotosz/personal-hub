// contract-tools: `compose` composes the gateways' supergraphs from the running services;
// `verify` checks every running service against the service contract; `diagram` draws the
// platform from its labels.
// `compose` and `verify` read the services from a JSON file that bin/compose-schema writes from
// Docker labels; `diagram` reads what bin/diagram collects with Docker.
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { collectCatalog, type ConnectionsFile } from './connections.ts';
import { compose, type Composition } from './compose.ts';
import { page } from './diagram.ts';
import type { Binding } from './labels.ts';
import { fromComposeConfig, fromInspect, platformOf, type Container } from './platform.ts';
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
  },
});
const command = positionals[0];
const variants: Variant[] = ['admin', 'public'];
const subgraphs = command === 'diagram' ? [] : await readSubgraphs(values.subgraphs);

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
  // Compose every variant first; write only when all of them succeeded, so a failure leaves
  // the gateways on the last working supergraphs.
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
  // The services' MCP tool files, one folder per variant, written whole and swapped in: a
  // gateway reads the folder at start (bin/compose-schema restarts it when the files changed).
  // A service whose file cannot be fetched has no tools this time (contract-verify fails it).
  for (const variant of variants) {
    const folder = `${values['tools-out']}/${variant}`;
    await rm(`${folder}.new`, { recursive: true, force: true });
    await mkdir(`${folder}.new`, { recursive: true });
    for (const service of subgraphs.filter((s) => s.mcpTools.includes(variant) && s[variant] !== undefined)) {
      try {
        await writeFile(`${folder}.new/${service.name}.graphql`, await fetchToolFile(service, variant));
      } catch (error) {
        console.error(`${service.name}: no ${variant} MCP tools: ${error instanceof Error ? error.message : String(error)}`);
      }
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
  console.error('usage: contract-tools compose | verify | diagram');
  process.exitCode = 2;
}
