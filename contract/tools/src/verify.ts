import { checkConventions } from './conventions.ts';
import { Kind, parse, type OperationDefinitionNode } from 'graphql';
import { bindingProblems, labelProblems, type Binding } from './labels.ts';
import { list } from './platform.ts';
import { fileProblems } from './connections.ts';
import { fetchConnectionsFile, fetchSdl, fetchToolFile, type Subgraph } from './subgraphs.ts';

export type Check = { name: string; ok: boolean; detail?: string };

/** Checks one service against the service contract (docs/architecture.md, "The service contract"). */
export async function verifyService(service: Subgraph, bindings?: Binding[]): Promise<Check[]> {
  const checks: Check[] = [];
  const check = async (name: string, run: () => Promise<string | undefined>) => {
    try {
      const problem = await run();
      checks.push(problem === undefined ? { name, ok: true } : { name, ok: false, detail: problem });
    } catch (error) {
      checks.push({ name, ok: false, detail: error instanceof Error ? error.message : String(error) });
    }
  };

  await check('GET /health returns 200 with a status', async () => {
    const response = await fetch(`${service.base}/health`);
    const body = (await response.json()) as { status?: unknown };
    return response.status === 200 && typeof body.status === 'string' ? undefined : `HTTP ${response.status} ${JSON.stringify(body)}`;
  });

  await check('GET /metrics is Prometheus text', async () => {
    const response = await fetch(`${service.base}/metrics`);
    const text = await response.text();
    return response.status === 200 && text.includes('# TYPE ') ? undefined : `HTTP ${response.status}`;
  });

  for (const variant of ['admin', 'public'] as const) {
    const url = service[variant];
    if (url === undefined) continue;
    await check(`${variant} GraphQL is a subgraph that follows the conventions`, async () => {
      const problems = checkConventions(await fetchSdl(url), variant);
      return problems.length === 0 ? undefined : problems.join('; ');
    });
  }

  for (const variant of service.mcpTools) {
    await check(`${variant} MCP tool file (contract/mcp-tools.md)`, async () => problemsInToolFile(service.name, await fetchToolFile(service, variant)));
  }

  if (service.connections) {
    await check('connections.yaml (contract/connections.md)', async () => {
      const problems = fileProblems(service.name, await fetchConnectionsFile(service));
      return problems.length === 0 ? undefined : problems.join('; ');
    });
  }

  await check('event and outside-service labels (contract/labels.md)', async () => {
    const problems = labelProblems(service.name, service.labels);
    return problems.length === 0 ? undefined : problems.join('; ');
  });

  // Only when the broker's bindings could be read (bin/compose-schema verify reads them).
  if (bindings !== undefined) {
    await check("consumed events match the broker's bindings (contract/labels.md)", async () => {
      const problems = bindingProblems(service.name, list(service.labels['personal-hub.events.consumes']), bindings);
      return problems.length === 0 ? undefined : problems.join('; ');
    });
  }

  return checks;
}

/**
 * A tool file holds only named operations, each marked `@mcpTool(name: "<service>_…",
 * description: "…")`, no fragments. Whether the composed API can answer them is checked by the
 * gateways at start (they leave a tool out, with the reason, when it cannot).
 */
function problemsInToolFile(service: string, text: string): string | undefined {
  const problems: string[] = [];
  for (const definition of parse(text).definitions) {
    if (definition.kind !== Kind.OPERATION_DEFINITION) {
      problems.push(`a ${definition.kind}: only operations belong in a tool file`);
      continue;
    }
    const operation = definition as OperationDefinitionNode;
    const tool = operation.directives?.find((d) => d.name.value === 'mcpTool');
    const arg = (name: string) => {
      const value = tool?.arguments?.find((a) => a.name.value === name)?.value;
      return value?.kind === Kind.STRING ? value.value : undefined;
    };
    const label = operation.name?.value ?? 'an unnamed operation';
    if (!operation.name) problems.push('an operation without a name');
    if (tool === undefined) problems.push(`${label} has no @mcpTool`);
    else {
      const name = arg('name');
      if (name === undefined || !name.startsWith(`${service}_`)) problems.push(`${label}: the tool name must start with "${service}_"`);
      if (!arg('description')) problems.push(`${label}: no description`);
    }
  }
  return problems.length === 0 ? undefined : problems.join('; ');
}
