import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { Diagnostics } from '../diagnostics';
import type { LedgerStore } from '../expenses/store';
import { cachedSchema, type ToolRegistrar } from './contracts';
import type { Principal } from './results';
import { PREGENERATED_TOOL_SCHEMAS } from './tool-schemas.generated';
import { registerExpenses } from './expenses';
import { registerEntries } from './entries';
import { registerRecurring } from './recurring';
import { registerGoals } from './goals';
import { registerInsights } from './insights';
import { registerCategories } from './categories';

const SERVER_INSTRUCTIONS = [
  'ContaMCP persists income and expenses across conversations. Prefer create_entry/list_entries over legacy expense-only tools. Never infer records from chat memory; ask about ambiguous amount, currency, date, or target.',
  'Money & retries: use positive decimal strings, explicit currency, and a fresh idempotencyKey per intended mutation (reuse key + identical input only on retries). Own-account transfers are neither income nor expenses; clarify refunds. When currency is unspecified, call get_preferences (null requires asking).',
  'Duplicates: on POSSIBLE_DUPLICATE, present candidates and ask if separate; pass duplicateConfirmation only after user confirmation, never automatically.',
  'Categories: required on every entry (bookkeeping labels, not tax advice). Call list_categories when custom categories may exist; infer the best default/custom match autonomously, ask when torn between two, use other only when nothing fits, and record without asking permission. Never auto-create categories silently; optionally suggest one after recording under the closest match. Create/update/archive custom categories or bulk reclassify_entries only on explicit request/confirmation (execute explicit requests directly).',
  'Corrections & deletes: list matching records first and supply user-provided match facts. If >1 record matches the user’s words, ask before any write—never pick by recency, list order, or last mentioned. Use returned ID and expectedVersion. Prefer updating over deleting; delete only after explicit confirmation.',
  'Recurring: an explicit user-established recurring item defaults to automatic recording—ask only for missing amount/currency/frequency/first billing date and state it will record each period (no second automation question). If a single expense looks recurring, ask once before scheduling. Automatic entries count in totals (source=recurring, paymentStatus=unverified); never claim bank verification, and note briefly when unverifiedCount > 0. Before logging a payment for a known subscription, check its recurring history even if the amount differs and reconcile its automatic entry in place with confirm_recurring_payment (existingEntryId, expectedEntryVersion, occurrenceDate). Confirm payments only after actual payment/receipt is reported. No money moves and no reminders are sent.',
  'Planning & reporting: savings contributions are explicit allocations, never expenses or inferred cash flow. Save preferences or monthly budgets only on explicit request. Prefer get_ledger_report for category/month comparisons. Follow nextCursor until null for exports (export_backup covers all 9 datasets).',
].join(' ');

export function registerAllTools(
  target: ToolRegistrar,
  store: LedgerStore,
  principal: Principal,
  diagnostics?: Diagnostics,
) {
  registerExpenses(target, store, principal, diagnostics);
  registerEntries(target, store, principal, diagnostics);
  registerRecurring(target, store, principal, diagnostics);
  registerGoals(target, store, principal, diagnostics);
  registerInsights(target, store, principal, diagnostics);
  registerCategories(target, store, principal, diagnostics);
}

function isZodSchema(value: unknown): value is z.ZodType {
  return value instanceof z.ZodType;
}

export function collectToolSchemas(): Record<string, { input: z.ZodType; output: z.ZodType }> {
  const collected: Record<string, { input: z.ZodType; output: z.ZodType }> = {};
  const capture: ToolRegistrar = {
    registerTool: ((name: string, config: { inputSchema?: unknown; outputSchema?: unknown }) => {
      if (!isZodSchema(config.inputSchema) || !isZodSchema(config.outputSchema)) {
        throw new Error(`Tool "${name}" must define Zod inputSchema and outputSchema.`);
      }
      collected[name] = { input: config.inputSchema, output: config.outputSchema };
    }) as unknown as ToolRegistrar['registerTool'],
  };
  registerAllTools(capture, {} as LedgerStore, { userId: '', scopes: [], resourceMetadata: '' });
  return collected;
}

export function expenseMcpServer(
  store: LedgerStore,
  principal: Principal,
  diagnostics?: Diagnostics,
  onlyTool?: string,
) {
  const server = new McpServer(
    { name: 'contamcp', version: '0.1.0' },
    { instructions: SERVER_INSTRUCTIONS },
  );
  const registrar: ToolRegistrar = {
    registerTool: ((name: string, config: Record<string, unknown>, cb: unknown) => {
      if (onlyTool !== undefined && name !== onlyTool) return undefined;
      const prebuilt = PREGENERATED_TOOL_SCHEMAS[name];
      const nextConfig = {
        ...config,
        ...(isZodSchema(config.inputSchema)
          ? {
              inputSchema: cachedSchema(
                config.inputSchema,
                prebuilt ? { input: prebuilt.input } : undefined,
              ),
            }
          : {}),
        ...(isZodSchema(config.outputSchema)
          ? {
              outputSchema: cachedSchema(
                config.outputSchema,
                prebuilt ? { output: prebuilt.output } : undefined,
                { skipValidatedOutput: true },
              ),
            }
          : {}),
      };
      return (server.registerTool as (...args: unknown[]) => unknown)(name, nextConfig, cb);
    }) as ToolRegistrar['registerTool'],
  };
  registerAllTools(registrar, store, principal, diagnostics);
  return server;
}

function requestedToolName(rawBody: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(rawBody);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const message = parsed as { method?: unknown; params?: { name?: unknown } };
    if (
      message.method === 'tools/call' &&
      typeof message.params?.name === 'string' &&
      Object.hasOwn(PREGENERATED_TOOL_SCHEMAS, message.params.name)
    ) {
      return message.params.name;
    }
  } catch {
    // Let the MCP transport produce the standard JSON-RPC parse error.
  }
}

export async function handleMcp(
  request: Request,
  store: LedgerStore,
  principal: Principal,
  diagnostics?: Diagnostics,
) {
  let onlyTool: string | undefined;
  let forwarded = request;
  if (
    request.method === 'POST' &&
    request.headers.get('Content-Type')?.toLowerCase().includes('application/json')
  ) {
    const body = await request.text();
    onlyTool = requestedToolName(body);
    forwarded = new Request(request, { body });
  }
  return createMcpHandler(() => expenseMcpServer(store, principal, diagnostics, onlyTool), {
    legacy: 'stateless',
    maxRequestBodySize: 16_384,
  }).fetch(forwarded);
}
