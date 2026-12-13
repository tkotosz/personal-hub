// MCP tools from GraphQL files, shared by the two MCP servers (gateway-mcp over the admin API,
// gateway-public over the public API); mounted next to each one's gateway.config.ts.
//
// A tool is one named operation marked `@mcpTool(name: "…", description: "…")` in a `.graphql`
// file (no fragments). At start a gateway keeps only the tools its composed API can answer: one
// tool the schema cannot answer (a service not running, or not composed yet) would stop the
// plugin's whole MCP server, and one that would only fail should not be offered.
import {
  buildSchema,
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
