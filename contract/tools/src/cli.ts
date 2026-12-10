// contract-tools: `compose` composes the gateways' supergraphs from the running services;
// `verify` checks every running service against the service contract.
// Both read the services from a JSON file that bin/compose-schema writes from Docker labels.
import { rename, rm, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { compose, type Composition } from './compose.ts';
import { readSubgraphs, type Variant } from './subgraphs.ts';
import { verifyService } from './verify.ts';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    subgraphs: { type: 'string', default: '/work/subgraphs.json' },
    out: { type: 'string', default: '/work/supergraph' },
  },
});
const command = positionals[0];
const variants: Variant[] = ['admin', 'public'];
const subgraphs = await readSubgraphs(values.subgraphs);

if (command === 'compose') {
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
} else if (command === 'verify') {
  let failed = false;
  for (const service of subgraphs) {
    for (const check of await verifyService(service)) {
      console.log(`${check.ok ? 'ok  ' : 'FAIL'} ${service.name}: ${check.name}${check.detail ? `\n       ${check.detail}` : ''}`);
      failed ||= !check.ok;
    }
  }
  if (subgraphs.length === 0) console.log('no running services to verify');
  process.exitCode = failed ? 1 : 0;
} else {
  console.error('usage: contract-tools compose | verify');
  process.exitCode = 2;
}
