// The saved queries of the public API (platform/gateways/public/operations), tried on the public
// schemas of the services in versions.env, before a pull request is merged (bin/check-public-queries).
import { buildSchema, GraphQLError, parse, validate } from 'graphql';
import type { KnownOperation } from './registry.ts';

export type BrokenQuery = { source: string; message: string };

/** What the public API can't answer, one entry for each thing wrong; `apiSchema` is null when no service offers public data. */
export function brokenQueries(apiSchema: string | null, queries: KnownOperation[]): BrokenQuery[] {
  if (apiSchema === null) return queries.map(({ source }) => ({ source, message: 'No service offers public data.' }));
  const schema = buildSchema(apiSchema);
  return queries.flatMap(({ source, document }) => {
    try {
      return validate(schema, parse(document)).map(({ message }) => ({ source, message }));
    } catch (error) {
      if (error instanceof GraphQLError) return [{ source, message: error.message }];
      throw error;
    }
  });
}
