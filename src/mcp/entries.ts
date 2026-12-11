import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { Diagnostics } from '../diagnostics';
import {
  createExpenseSchema,
  currencySchema,
  deleteEntrySchema,
  entryTypeSchema,
  filterSchema,
  listExpenseSchema,
  updateEntrySchema,
} from '../domain/expense';
import { exportSchema } from '../domain/insights';
import { exportEntryPage } from '../expenses/queries';
import {
  createExpense,
  deleteExpense,
  getCashFlow,
  listExpenses,
  updateExpense,
} from '../expenses/service';
import type { LedgerStore } from '../expenses/store';
import {
  cachedSchema,
  entryExportOutput,
  entryOutput,
  entryResponseSchema,
  ledgerSecurity,
  readAnnotations,
  writeAnnotations,
} from './contracts';
import { type Principal, toolResult } from './results';

const createEntryInputSchema = createExpenseSchema.safeExtend({ type: entryTypeSchema });

const listEntriesOutputSchema = z.object({
  entries: z.array(entryResponseSchema),
  nextCursor: z.string().nullable(),
});

const getCashFlowInputSchema = filterSchema.safeExtend({ type: z.never().optional() });

const getCashFlowOutputSchema = z.object({
  totals: z.array(
    z.object({
      currency: currencySchema,
      income: z.string(),
      expenses: z.string(),
      net: z.string(),
      unverifiedCount: z.number().int(),
    }),
  ),
});

export function registerEntries(
  server: McpServer,
  store: LedgerStore,
  principal: Principal,
  diagnostics?: Diagnostics,
) {
  server.registerTool(
    'create_entry',
    {
      description:
        'Record one confirmed income or expense (explicit type/currency/category, positive decimal string). Pauses on POSSIBLE_DUPLICATE until user confirms; reconcile matching automatic recurring occurrences via confirm_recurring_payment instead of duplicating.',
      inputSchema: cachedSchema(createEntryInputSchema),
      outputSchema: cachedSchema(entryOutput),
      annotations: writeAnnotations,
      _meta: ledgerSecurity('ledger:write'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:write',
        entryOutput,
        async () => ({ entry: await createExpense(store, principal.userId, input) }),
        diagnostics,
      ),
  );
  server.registerTool(
    'list_entries',
    {
      description:
        'List persisted income/expenses by description substring, amount range, type, date, category, currency, or paymentStatus (deleted=only for restoration). Page with nextCursor and unchanged filters.',
      inputSchema: cachedSchema(listExpenseSchema),
      outputSchema: cachedSchema(listEntriesOutputSchema),
      annotations: readAnnotations,
      _meta: ledgerSecurity('ledger:read'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:read',
        listEntriesOutputSchema,
        async () => {
          const result = await listExpenses(store, principal.userId, input);
          return { entries: result.expenses, nextCursor: result.nextCursor };
        },
        diagnostics,
      ),
  );
  server.registerTool(
    'update_entry',
    {
      description:
        'Update one user-identified income or expense using listed entryId, expectedVersion, and user-provided match facts. Multiple matches are rejected. Type is immutable (delete and recreate after confirmation).',
      inputSchema: cachedSchema(updateEntrySchema),
      outputSchema: cachedSchema(entryOutput),
      annotations: { ...writeAnnotations, destructiveHint: true },
      _meta: ledgerSecurity('ledger:write'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:write',
        entryOutput,
        async () => ({
          entry: await updateExpense(store, principal.userId, {
            expenseId: input.entryId,
            expectedVersion: input.expectedVersion,
            match: input.match,
            changes: input.changes,
            idempotencyKey: input.idempotencyKey,
          }),
        }),
        diagnostics,
      ),
  );
  server.registerTool(
    'delete_entry',
    {
      description:
        'Soft-delete one user-confirmed income or expense using listed entryId, expectedVersion, and user-provided match facts. Preserves audit history and does not reopen a recurring occurrence.',
      inputSchema: cachedSchema(deleteEntrySchema),
      outputSchema: cachedSchema(entryOutput),
      annotations: { ...writeAnnotations, destructiveHint: true },
      _meta: ledgerSecurity('ledger:write'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:write',
        entryOutput,
        async () => ({
          entry: await deleteExpense(store, principal.userId, {
            expenseId: input.entryId,
            expectedVersion: input.expectedVersion,
            match: input.match,
            idempotencyKey: input.idempotencyKey,
          }),
        }),
        diagnostics,
      ),
  );
  server.registerTool(
    'get_cash_flow',
    {
      description:
        'Exact recorded income, expenses, and net by currency with inclusive filters. Includes automatic charges (unverifiedCount; filterable via paymentStatus). Not an account balance, net worth, or savings.',
      inputSchema: cachedSchema(getCashFlowInputSchema),
      outputSchema: cachedSchema(getCashFlowOutputSchema),
      annotations: readAnnotations,
      _meta: ledgerSecurity('ledger:read'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:read',
        getCashFlowOutputSchema,
        () => getCashFlow(store, principal.userId, input),
        diagnostics,
      ),
  );
  server.registerTool(
    'export_entries',
    {
      description:
        'Export a bounded live page of income and expenses (including deleted) as JSON or CSV. Follow nextCursor until null; use export_backup for all datasets and history.',
      inputSchema: cachedSchema(exportSchema),
      outputSchema: cachedSchema(entryExportOutput),
      annotations: readAnnotations,
      _meta: ledgerSecurity('ledger:read'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:read',
        entryExportOutput,
        () => exportEntryPage(store, principal.userId, input),
        diagnostics,
      ),
  );
}
