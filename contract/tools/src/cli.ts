// contract-tools: `compose` writes the supergraphs and schema snapshots;
// `verify` checks every service against the contract and the snapshots against a fresh composition.
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { compose } from './compose.ts';
import { readSubgraphs, type Variant } from './subgraphs.ts';
import { verifyService } from './verify.ts';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    subgraphs: { type: 'string', default: '/repo/platform/gateways/subgraphs.json' },
    gateways: { type: 'string', default: '/repo/platform/gateways' },
    snapshots: { type: 'string', default: '/repo/contract/schema' },
  },
});
const command = positionals[0];
const variants: Variant[] = ['admin', 'public'];
const subgraphs = await readSubgraphs(values.subgraphs);

if (command === 'compose') {
  for (const variant of variants) {
    if (!subgraphs.some((s) => s[variant] !== undefined)) {
      console.log(`skipped ${variant}: no service has a ${variant} subgraph`);
      continue;
    }
    const result = await compose(subgraphs, variant);
    await writeFile(`${values.gateways}/${variant}/supergraph.graphql`, result.supergraphSdl);
    await writeFile(`${values.snapshots}/${variant}.graphql`, result.publicSdl);
    console.log(`composed ${variant}: ${subgraphs.filter((s) => s[variant] !== undefined).map((s) => s.name).join(', ')}`);
  }
} else if (command === 'verify') {
  let failed = false;
  for (const service of subgraphs) {
    for (const check of await verifyService(service)) {
      console.log(`${check.ok ? 'ok  ' : 'FAIL'} ${service.name}: ${check.name}${check.detail ? `\n       ${check.detail}` : ''}`);
      failed ||= !check.ok;
    }
  }
  for (const variant of variants) {
    if (!subgraphs.some((s) => s[variant] !== undefined)) continue;
    const fresh = (await compose(subgraphs, variant)).publicSdl;
    const committed = await readFile(`${values.snapshots}/${variant}.graphql`, 'utf8').catch(() => '');
    const same = fresh === committed;
    console.log(`${same ? 'ok  ' : 'FAIL'} ${variant} schema matches contract/schema/${variant}.graphql${same ? '' : ' (run `make compose-schema` and review the diff)'}`);
    failed ||= !same;
  }
  process.exitCode = failed ? 1 : 0;
} else {
  console.error('usage: contract-tools compose | verify');
  process.exitCode = 2;
}
