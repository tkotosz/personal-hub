// MCP tools from GraphQL files, for the public MCP server (gateway-public over the public API);
// mounted next to its gateway.config.ts. (The owner's MCP server, Admin MCP, has curated tools of
// its own; the services' admin tool files feed the automations catalog.)
//
// Each service serves its own tool files (`GET /mcp-tools/admin.graphql`, `/mcp-tools/public.graphql`,
// announced with the label `personal-hub.mcp-tools`); bin/compose-schema collects them into
// var/mcp-tools/<variant>/<service>.graphql, the folder a gateway reads (contract/mcp-tools.md).
//
// A tool is one named operation marked `@mcpTool(name: "…", description: "…")` in a `.graphql`
// file (no fragments). At start a gateway keeps only the tools its composed API can answer: one
// tool the schema cannot answer (a service not running, or not composed yet) would stop the
// plugin's whole MCP server, and one that would only fail should not be offered.
import {
  buildSchema,
  type FieldNode,
  Kind,
  KnownDirectivesRule,
  parse,
  specifiedRules,
  validate,
  type OperationDefinitionNode,
} from 'graphql';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

type Log = { info: (message: string) => void };

/**
 * Every operation marked `@mcpTool` in the `.graphql` files of these folders (missing folders
 * are skipped), with each `{NAME}` of `replacements` filled in.
 */
export function toolOperations(folders: string[], replacements: Record<string, string> = {}): OperationDefinitionNode[] {
  return folders.filter((folder) => existsSync(folder)).flatMap((folder) =>
    readdirSync(folder)
      .filter((file) => file.endsWith('.graphql'))
      .sort()
      .flatMap((file) => {
        let text = readFileSync(join(folder, file), 'utf8');
        for (const [name, value] of Object.entries(replacements)) text = text.replaceAll(`{${name}}`, value);
        return parse(text).definitions.filter(
          (definition): definition is OperationDefinitionNode =>
            definition.kind === Kind.OPERATION_DEFINITION && definition.directives?.some((d) => d.name.value === 'mcpTool') === true,
        );
      }),
  );
}

export function toolName(operation: OperationDefinitionNode): string {
  const argument = operation.directives
    ?.find((d) => d.name.value === 'mcpTool')
    ?.arguments?.find((a) => a.name.value === 'name');
  if (argument?.value.kind !== Kind.STRING) throw new Error(`@mcpTool on ${operation.name?.value ?? 'an operation'} has no name`);
  return argument.value.value;
}

/**
 * The operations the composed API (its `*.schema.graphql`, written by bin/compose-schema) can
 * answer; each one left out is logged with the reason.
 */
export function usableTools(operations: OperationDefinitionNode[], schemaFile: string, log: Log): OperationDefinitionNode[] {
  if (!existsSync(schemaFile)) {
    if (operations.length > 0) log.info(`No services composed yet: no tools (${operations.length} in the tool files)`);
    return [];
  }
  const schema = buildSchema(readFileSync(schemaFile, 'utf8'));
  // The @mcp… directives are the MCP plugin's, not the schema's.
  const rules = specifiedRules.filter((rule) => rule !== KnownDirectivesRule);
  return operations.filter((operation) => {
    if (!operation.name) {
      log.info(`Tool ${toolName(operation)} left out: its operation has no name`);
      return false;
    }
    const errors = validate(schema, { kind: Kind.DOCUMENT, definitions: [operation] }, rules);
    if (errors.length > 0) log.info(`Tool ${toolName(operation)} left out: ${errors[0].message}`);
    return errors.length === 0;
  });
}

/** A string argument of the operation's `@mcpTool` directive, if given. */
function toolArgument(operation: OperationDefinitionNode, name: string): string | undefined {
  const argument = operation.directives
    ?.find((d) => d.name.value === 'mcpTool')
    ?.arguments?.find((a) => a.name.value === name);
  return argument?.value.kind === Kind.STRING ? argument.value.value : undefined;
}

/**
 * How an assistant may treat a tool, from the operation itself: a query only reads; a mutation
 * writes; it is destructive (an assistant asks before using it, by default) when its field is
 * `delete…`, `revoke…` or `purge…` (undone only within 30 days, or never), or when the tool file
 * marks it `@mcpTool(…, confirm: "always")` (for example creating a public link: nothing is
 * deleted, but a private file becomes downloadable by anyone). MCP assumes destructive unless
 * told otherwise, so every writing tool says which it is.
 */
export function annotations(operation: OperationDefinitionNode) {
  if (operation.operation === 'query') return { readOnlyHint: true, openWorldHint: false };
  const field = (operation.selectionSet.selections[0] as FieldNode).name.value;
  const destructive =
    ['delete', 'revoke', 'purge'].some((verb) => field.startsWith(verb)) || toolArgument(operation, 'confirm') === 'always';
  return { readOnlyHint: false, destructiveHint: destructive, openWorldHint: false };
}
