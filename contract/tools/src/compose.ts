import { composeServices } from '@theguild/federation-composition';
import { parse } from 'graphql';
import { fetchSdl, type Subgraph, type Variant } from './subgraphs.ts';

export type Composition = { supergraphSdl: string; publicSdl: string };

/** Composes the admin or public supergraph from every subgraph's live SDL. */
export async function compose(subgraphs: Subgraph[], variant: Variant): Promise<Composition> {
  const services = await Promise.all(
    subgraphs.flatMap((subgraph) => {
      const url = subgraph[variant];
      return url === undefined ? [] : [(async () => ({ name: subgraph.name, url, typeDefs: parse(await fetchSdl(url)) }))()];
    }),
  );
  const result = composeServices(services);
  if (result.errors !== undefined && result.errors.length > 0) {
    throw new Error(`${variant} composition failed:\n- ${result.errors.map((e) => e.message).join('\n- ')}`);
  }
  if (result.supergraphSdl === undefined || result.publicSdl === undefined) {
    throw new Error(`${variant} composition returned no schema`);
  }
  return { supergraphSdl: result.supergraphSdl, publicSdl: result.publicSdl };
}
