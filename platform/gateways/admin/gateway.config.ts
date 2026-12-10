// gateway-admin: the one door to private data. Every request needs a valid identity-provider
// token for the one allowed, verified email address, issued to one of the listed apps.
// Services behind it have no login code: they are on the internal network only.
import {
  createRemoteJwksSigningKeyProvider,
  defineConfig,
  extractFromHeader,
  type GatewayPlugin,
} from '@graphql-hive/gateway';
import { GraphQLError } from 'graphql';

function env(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
}

/** Refuses any token whose email is not the allowed, verified address. */
function allowedEmailOnly(allowedEmail: string): GatewayPlugin {
  return {
    onExecute({ args, setResultAndStopExecution }) {
      const claims = (args.contextValue as { jwt?: { payload?: Record<string, unknown> } }).jwt?.payload;
      const email = typeof claims?.email === 'string' ? claims.email.toLowerCase() : null;
      if (claims?.email_verified !== true || email !== allowedEmail.toLowerCase()) {
        setResultAndStopExecution({
          errors: [new GraphQLError('Forbidden', { extensions: { code: 'FORBIDDEN', http: { status: 403 } } })],
        });
      }
    },
  };
}

export const gatewayConfig = defineConfig({
  // The composed supergraph, written by `make compose-schema` and reviewed in git.
  supergraph: '/gateway/supergraph.graphql',
  graphqlEndpoint: '/graphql',
  landingPage: false,
  graphiql: false,
  jwt: {
    signingKeyProviders: [createRemoteJwksSigningKeyProvider({ jwksUri: env('IDENTITY_JWKS_URL') })],
    tokenLookupLocations: [extractFromHeader({ name: 'authorization', prefix: 'Bearer' })],
    tokenVerification: {
      issuer: env('IDENTITY_ISSUER'),
      // The apps that may call this gateway: each is a client in the identity provider.
      audience: env('ALLOWED_APPS').split(','),
      algorithms: ['RS256'],
    },
    reject: { missingToken: true, invalidToken: true },
  },
  plugins: () => [allowedEmailOnly(env('ADMIN_EMAIL'))],
  propagateHeaders: {
    fromClientToSubgraphs: ({ request }) => ({
      'x-correlation-id': request.headers.get('x-correlation-id'),
    }),
  },
  prometheus: {
    // Its outgoing-fetch metric throws on supergraph loading (a request without a method);
    // subgraph timings are still in graphql_gateway_subgraph_execute_duration.
    metrics: { graphql_gateway_fetch_duration: false },
  },
});
