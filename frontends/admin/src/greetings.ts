import { graphql, type UserError } from './api.ts';

export type Greeting = {
  id: string;
  message: string;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  deletedAt: string | null;
};

export type GreetingPage = {
  nodes: Greeting[];
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  totalCount: number;
};

export type Payload = { greeting: Greeting | null; userErrors: UserError[] };

const FIELDS = 'id message createdAt updatedAt publishedAt deletedAt';
const PAYLOAD = `greeting { ${FIELDS} } userErrors { path code message }`;
const PAGE = `nodes { ${FIELDS} } pageInfo { hasNextPage endCursor } totalCount`;

export async function listGreetings(token: string, after: string | null): Promise<GreetingPage> {
  const data = await graphql<{ greetings: GreetingPage }>(
    token,
    `query Greetings($after: String) { greetings(first: 20, after: $after) { ${PAGE} } }`,
    { after },
  );
  return data.greetings;
}

/** Soft-deleted greetings, restorable for 30 days. */
export async function listDeletedGreetings(token: string): Promise<GreetingPage> {
  const data = await graphql<{ deletedGreetings: GreetingPage }>(
    token,
    `query DeletedGreetings { deletedGreetings(first: 100) { ${PAGE} } }`,
  );
  return data.deletedGreetings;
}

async function mutate(token: string, name: string, signature: string, call: string, variables: Record<string, unknown>): Promise<Payload> {
  const data = await graphql<Record<string, Payload>>(
    token,
    `mutation ${name[0].toUpperCase()}${name.slice(1)}(${signature}) { ${name}(${call}) { ${PAYLOAD} } }`,
    variables,
  );
  return data[name];
}

export const createGreeting = (token: string, message: string) =>
  mutate(token, 'createGreeting', '$message: String!', 'input: { message: $message }', { message });

export const updateGreeting = (token: string, id: string, message: string) =>
  mutate(token, 'updateGreeting', '$id: ID!, $message: String!', 'input: { id: $id, message: $message }', { id, message });

export const publishGreeting = (token: string, id: string) => mutate(token, 'publishGreeting', '$id: ID!', 'id: $id', { id });
export const deleteGreeting = (token: string, id: string) => mutate(token, 'deleteGreeting', '$id: ID!', 'id: $id', { id });
export const restoreGreeting = (token: string, id: string) => mutate(token, 'restoreGreeting', '$id: ID!', 'id: $id', { id });

/** Draft, Published, or Published with edits that are not public yet. */
export function status(greeting: Greeting): 'draft' | 'published' | 'changed' {
  if (greeting.publishedAt === null) return 'draft';
  return greeting.updatedAt > greeting.publishedAt ? 'changed' : 'published';
}
