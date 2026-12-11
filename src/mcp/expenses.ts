import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { Diagnostics } from '../diagnostics';
import {
  createExpenseSchema,
  currencySchema,
  deleteExpenseSchema,
  filterSchema,
  listExpenseSchema,
  updateExpenseSchema,
} from '../domain/expense';
import { exportSchema } from '../domain/insights';
import { exportEntryPage } from '../expenses/queries';
import {
  createExpense,
  deleteExpense,
  getExpenseSummary,
  listExpenses,
  updateExpense,
} from '../expenses/service';
import type { LedgerStore } from '../expenses/store';
import {
  cachedSchema,
  entryResponseSchema,
  expenseExportOutput,
  readAnnotations,
  writeAnnotations,
} from './contracts';
import { type Principal, toolResult } from './results';

const createExpenseInputSchema = createExpenseSchema.safeExtend({
  type: z.literal('expense').default('expense'),
});

const expenseOutput = z.object({ expense: entryResponseSchema });

const listExpensesInputSchema = listExpenseSchema.safeExtend({
  type: z.literal('expense').optional(),
});

const listExpensesOutputSchema = z.object({
  expenses: z.array(entryResponseSchema),
  nextCursor: z.string().nullable(),
});

const getExpenseSummaryInputSchema = filterSchema.safeExtend({
  type: z.literal('expense').optional(),
});

const getExpenseSummaryOutputSchema = z.object({
  totals: z.array(
    z.object({
      currency: currencySchema,
      amountMinor: z.string(),
      amount: z.string(),
      count: z.number().int(),
      unverifiedCount: z.number().int(),
    }),
  ),
});

export function registerExpenses(
  server: McpServer,
  store: LedgerStore,
  principal: Principal,
  diagnostics?: Diagnostics,
) {
  server.registerTool(
    'create_expense',
    {
      description:
        'Legacy expense-only write: record one confirmed expense (positive decimal amount, required currency/category; omitted date = today in Mexico City).',
      inputSchema: cachedSchema(createExpenseInputSchema),
      outputSchema: cachedSchema(expenseOutput),
      annotations: writeAnnotations,
      _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['expenses:read', 'expenses:write'] }] },
    },
    (input) =>
      toolResult(
        principal,
        'expenses:write',
        expenseOutput,
        async () => ({
          expense: await createExpense(store, principal.userId, input),
        }),
        diagnostics,
      ),
  );
  server.registerTool(
    'list_expenses',
    {
      description:
        'Legacy expense-only read: search persisted expenses newest date first with inclusive date/amount filters and nextCursor pagination.',
      inputSchema: cachedSchema(listExpensesInputSchema),
      outputSchema: cachedSchema(listExpensesOutputSchema),
      annotations: readAnnotations,
      _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['expenses:read'] }] },
    },
    (input) =>
      toolResult(
        principal,
        'expenses:read',
        listExpensesOutputSchema,
        () => listExpenses(store, principal.userId, { ...input, type: 'expense' }),
        diagnostics,
      ),
  );
  server.registerTool(
    'update_expense',
    {
      description:
        'Legacy expense-only update: correct one user-identified expense using listed expenseId, expectedVersion, and user-provided match facts (multiple matches are rejected).',
      inputSchema: cachedSchema(updateExpenseSchema),
      outputSchema: cachedSchema(expenseOutput),
      annotations: { ...writeAnnotations, destructiveHint: true },
      _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['expenses:read', 'expenses:write'] }] },
    },
    (input) =>
      toolResult(
        principal,
        'expenses:write',
        expenseOutput,
        async () => ({
          expense: await updateExpense(store, principal.userId, {
            ...input,
            match: { ...input.match, type: 'expense' },
          }),
        }),
        diagnostics,
      ),
  );
  server.registerTool(
    'delete_expense',
    {
      description:
        'Legacy expense-only delete: soft-delete one user-confirmed expense using listed expenseId, expectedVersion, and user-provided match facts (audit history retained; undoable via restore_entry).',
      inputSchema: cachedSchema(deleteExpenseSchema),
      outputSchema: cachedSchema(expenseOutput),
      annotations: { ...writeAnnotations, destructiveHint: true },
      _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['expenses:read', 'expenses:write'] }] },
    },
    (input) =>
      toolResult(
        principal,
        'expenses:write',
        expenseOutput,
        async () => ({
          expense: await deleteExpense(store, principal.userId, {
            ...input,
            match: { ...input.match, type: 'expense' },
          }),
        }),
        diagnostics,
      ),
  );
  server.registerTool(
    'get_expense_summary',
    {
      description:
        'Legacy expense-only totals grouped by currency with inclusive filters (includes automatic charges via unverifiedCount). Never sum across currencies.',
      inputSchema: cachedSchema(getExpenseSummaryInputSchema),
      outputSchema: cachedSchema(getExpenseSummaryOutputSchema),
      annotations: readAnnotations,
      _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['expenses:read'] }] },
    },
    (input) =>
      toolResult(
        principal,
        'expenses:read',
        getExpenseSummaryOutputSchema,
        () => getExpenseSummary(store, principal.userId, { ...input, type: 'expense' }),
        diagnostics,
      ),
  );
  server.registerTool(
    'export_expenses',
    {
      description:
        'Legacy expense-only export: bounded live page of expenses (including deleted) as JSON or CSV. Follow nextCursor until null.',
      inputSchema: cachedSchema(exportSchema),
      outputSchema: cachedSchema(expenseExportOutput),
      annotations: readAnnotations,
      _meta: { securitySchemes: [{ type: 'oauth2', scopes: ['expenses:read'] }] },
    },
    (input) =>
      toolResult(
        principal,
        'expenses:read',
        expenseExportOutput,
        async () => {
          const { entries, ...result } = await exportEntryPage(
            store,
            principal.userId,
            input,
            'expense',
          );
          return entries ? { ...result, expenses: entries } : result;
        },
        diagnostics,
      ),
  );
}
