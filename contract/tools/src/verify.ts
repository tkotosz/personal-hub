import { checkConventions } from './conventions.ts';
import { fetchSdl, type Subgraph } from './subgraphs.ts';

export type Check = { name: string; ok: boolean; detail?: string };

/** Checks one service against the service contract (docs/architecture.md, "The service contract"). */
export async function verifyService(service: Subgraph): Promise<Check[]> {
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

  return checks;
}
