import { composeServices } from '@theguild/federation-composition';
import { parse } from 'graphql';
import { fetchSdl, type Subgraph, type Variant } from './subgraphs.ts';

/** A composed API: the supergraph the gateways read, the API as clients see it, and each subgraph's SDL. */
export type Composition = { supergraphSdl: string; publicSdl: string; subgraphs: { service: string; sdl: string }[] };

/** Composes the admin or public supergraph from every running subgraph's live SDL. */
export async function compose(subgraphs: Subgraph[], variant: Variant): Promise<Composition> {
  const services = await Promise.all(
    subgraphs.flatMap((subgraph) => {
      const url = subgraph[variant];
      return url === undefined ? [] : [(async () => ({ service: subgraph.name, url, sdl: await fetchSdl(url) }))()];
    }),
  );
  return composeSdls(services, variant);
}

/**
 * Composes the admin or public supergraph from subgraphs' SDL as given; `url` is where the gateway
 * would send their part of a query (a check that writes nothing may give any).
 */
export function composeSdls(services: { service: string; url: string; sdl: string }[], variant: Variant): Composition {
  const result = composeServices(services.map((s) => ({ name: s.service, url: s.url, typeDefs: parse(s.sdl) })));
  if (result.errors !== undefined && result.errors.length > 0) {
    throw new Error(`${variant} composition failed:\n- ${result.errors.map((e) => e.message).join('\n- ')}`);
  }
  if (result.supergraphSdl === undefined || result.publicSdl === undefined) {
    throw new Error(`${variant} composition returned no schema`);
  }
  return {
    supergraphSdl: result.supergraphSdl,
    publicSdl: result.publicSdl,
    subgraphs: services.map((s) => ({ service: s.service, sdl: s.sdl })),
  };
}
