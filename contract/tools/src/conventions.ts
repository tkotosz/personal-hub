import {
  buildASTSchema,
  getNamedType,
  isEnumType,
  isNonNullType,
  isObjectType,
  isListType,
  parse,
  type GraphQLField,
  type GraphQLObjectType,
  type GraphQLSchema,
} from 'graphql';

/** Federation additions every subgraph SDL relies on, so the SDL can be built on its own. */
const FEDERATION_DEFINITIONS = `
  scalar FieldSet
  scalar link__Import
  directive @link(url: String!, import: [link__Import]) repeatable on SCHEMA
  directive @key(fields: FieldSet!, resolvable: Boolean = true) repeatable on OBJECT | INTERFACE
  directive @shareable repeatable on OBJECT | FIELD_DEFINITION
`;

/** Fields the federation library adds to Query (some libraries include them in the SDL). */
const FEDERATION_FIELDS = ['_service', '_entities'];

const CAMEL_CASE = /^[a-z][A-Za-z0-9]*$/;
const UPPER_SNAKE = /^[A-Z][A-Z0-9_]*$/;
// verbNoun: a lowercase verb, then a capitalised noun (createGreeting, syncActivities, revokeShare).
// Any verb: the shape is the rule, not a list of verbs.
const MUTATION_NAME = /^[a-z]+[A-Z][A-Za-z0-9]*$/;

/**
 * Checks a subgraph SDL against the GraphQL conventions in contract/graphql-conventions.md.
 * Returns one message per violation; an empty list means the schema conforms.
 */
export function checkConventions(sdl: string, variant: 'admin' | 'public'): string[] {
  const schema = buildASTSchema(parse(sdl + FEDERATION_DEFINITIONS), { assumeValidSDL: true });
  const problems: string[] = [];

  for (const type of Object.values(schema.getTypeMap())) {
    if (type.name.startsWith('__') || ['_Service', '_Entity', '_Any', 'link__Import'].includes(type.name)) continue;
    if (isObjectType(type)) {
      for (const field of Object.values(type.getFields())) {
        if (FEDERATION_FIELDS.includes(field.name)) continue;
        if (!CAMEL_CASE.test(field.name)) problems.push(`${type.name}.${field.name}: field names are camelCase`);
        if (field.name === 'id' && String(field.type) !== 'ID!') problems.push(`${type.name}.id: must be ID!`);
      }
    }
    if (isEnumType(type)) {
      for (const value of type.getValues()) {
        if (!UPPER_SNAKE.test(value.name)) problems.push(`${type.name}.${value.name}: enum values are UPPER_SNAKE`);
      }
    }
  }

  for (const field of Object.values(schema.getQueryType()?.getFields() ?? {})) {
    const named = getNamedType(field.type);
    if (named.name.endsWith('Connection')) problems.push(...checkConnectionField(field));
  }

  const mutation = schema.getMutationType();
  if (mutation !== null && mutation !== undefined) {
    if (variant === 'public') problems.push('public schema: mutations need an explicit allowlist (none yet)');
    for (const field of Object.values(mutation.getFields())) problems.push(...checkMutationField(schema, field));
  }

  return problems;
}

function checkConnectionField(field: GraphQLField<unknown, unknown>): string[] {
  const problems: string[] = [];
  const where = `Query.${field.name}`;
  const args = Object.fromEntries(field.args.map((a) => [a.name, String(a.type)]));
  if (args.first !== 'Int') problems.push(`${where}: lists take first: Int`);
  if (args.after !== 'String') problems.push(`${where}: lists take after: String`);
  if (!isNonNullType(field.type)) problems.push(`${where}: a list result is non-null`);

  const connection = getNamedType(field.type) as GraphQLObjectType;
  const fields = connection.getFields();
  const nodes = fields.nodes?.type;
  if (nodes === undefined || !isNonNullType(nodes) || !isListType(nodes.ofType)) problems.push(`${connection.name}.nodes: must be [Node!]!`);
  if (String(fields.pageInfo?.type) !== 'PageInfo!') problems.push(`${connection.name}.pageInfo: must be PageInfo!`);
  if (String(fields.totalCount?.type) !== 'Int!') problems.push(`${connection.name}.totalCount: must be Int!`);
  return problems;
}

function checkMutationField(schema: GraphQLSchema, field: GraphQLField<unknown, unknown>): string[] {
  const problems: string[] = [];
  const where = `Mutation.${field.name}`;
  if (!MUTATION_NAME.test(field.name)) problems.push(`${where}: mutation names are verbNoun: a lowercase verb, then a capitalised noun (createGreeting, syncActivities, …)`);
  const payload = getNamedType(field.type);
  if (!isNonNullType(field.type) || !payload.name.endsWith('Payload') || !isObjectType(payload)) {
    problems.push(`${where}: returns a non-null …Payload type`);
    return problems;
  }
  if (String(payload.getFields().userErrors?.type) !== '[UserError!]!') problems.push(`${payload.name}.userErrors: must be [UserError!]!`);
  const userError = schema.getType('UserError');
  if (!isObjectType(userError)) {
    problems.push('UserError type is missing');
  } else {
    const f = userError.getFields();
    if (String(f.path?.type) !== '[String!]' || String(f.code?.type) !== 'String!' || String(f.message?.type) !== 'String!') {
      problems.push('UserError: must be { path: [String!], code: String!, message: String! }');
    }
  }
  return problems;
}
