import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { Diagnostics } from '../diagnostics';
import { currencySchema, restoreEntrySchema } from '../domain/expense';
import {
  backupDatasetSchema,
  backupSchema,
  historySchema,
  listBudgetsSchema,
  reportSchema,
  setBudgetSchema,
  setPreferencesSchema,
} from '../domain/insights';
import { exportBackup, getActivityHistory, getLedgerReport } from '../expenses/queries';
import { restoreEntry } from '../expenses/service';
import type { LedgerStore } from '../expenses/store';
import {
  getPreferences,
  listMonthlyBudgets,
  setMonthlyBudget,
  setPreferences,
} from '../planning/budgets';
import {
  budgetResponseSchema,
  cachedSchema,
  entryOutput,
  ledgerSecurity,
  readAnnotations,
  savedPreferencesResponseSchema,
  writeAnnotations,
} from './contracts';
import { type Principal, toolResult } from './results';

const read = readAnnotations;
const write = { ...writeAnnotations, destructiveHint: true };
const readSecurity = ledgerSecurity('ledger:read');
const writeSecurity = ledgerSecurity('ledger:write');
const empty = z.strictObject({});
const totals = z.array(
  z.object({
    currency: currencySchema,
    income: z.string(),
    expenses: z.string(),
    net: z.string(),
    unverifiedCount: z.number().int(),
  }),
);
const period = z.object({
  from: z.string(),
  to: z.string(),
  totals,
  groups: z.array(
    z.object({
      bucket: z.string(),
      type: z.enum(['income', 'expense']),
      currency: currencySchema,
      amount: z.string(),
      amountMinor: z.string(),
      count: z.number().int(),
      unverifiedCount: z.number().int(),
    }),
  ),
});
const reportOutput = z.object({
  groupBy: z.enum(['category', 'month']),
  timezone: z.string(),
  current: period,
  previous: period.nullable(),
  changes: z.array(
    z.object({
      currency: currencySchema,
      incomeDifference: z.string(),
      expenseDifference: z.string(),
      netDifference: z.string(),
    }),
  ),
});
const historyOutput = z.object({
  activity: z.array(
    z.object({
      version: z.number().int(),
      recordedAt: z.string(),
      before: z.unknown(),
      after: z.unknown(),
      details: z.record(z.string(), z.unknown()),
    }),
  ),
  nextAfterVersion: z.number().int().nullable(),
});
const preferencesOutput = z.object({
  defaultCurrency: currencySchema.nullable(),
  version: z.number().int(),
  timezone: z.string(),
});
const savedPreferencesOutput = z.object({ preferences: savedPreferencesResponseSchema });
const savedBudgetOutput = z.object({ budget: budgetResponseSchema });
const budgetsOutput = z.object({
  month: z.string(),
  timezone: z.string(),
  budgets: z.array(
    budgetResponseSchema.extend({
      spentAmount: z.string(),
      confirmedSpentAmount: z.string(),
      unverifiedAmount: z.string(),
      remainingAmount: z.string(),
      overBudget: z.boolean(),
      count: z.number().int(),
    }),
  ),
});
const backupOutput = z.object({
  dataset: backupDatasetSchema,
  exportedAt: z.string(),
  consistency: z.literal('live'),
  count: z.number().int(),
  records: z.array(z.record(z.string(), z.unknown())),
  nextCursor: z.string().nullable(),
});
export function registerInsights(
  server: McpServer,
  store: LedgerStore,
  principal: Principal,
  diagnostics?: Diagnostics,
) {
  server.registerTool(
    'get_ledger_report',
    {
      description:
        'Exact category or month breakdown of income/expenses over <=366 inclusive days, with optional prior-period comparison. Currencies stay separate; unverifiedCount marks automatic entries.',
      inputSchema: cachedSchema(reportSchema),
      outputSchema: cachedSchema(reportOutput),
      annotations: read,
      _meta: readSecurity,
    },
    (input) =>
      toolResult(
        principal,
        'ledger:read',
        reportOutput,
        () => getLedgerReport(store, principal.userId, input),
        diagnostics,
      ),
  );
  server.registerTool(
    'get_activity_history',
    {
      description:
        'Read before/after audit history for one selected entry, recurring schedule, goal, budget, or custom category (including deletions). Page with nextAfterVersion.',
      inputSchema: cachedSchema(historySchema),
      outputSchema: cachedSchema(historyOutput),
      annotations: read,
      _meta: readSecurity,
    },
    (input) =>
      toolResult(
        principal,
        'ledger:read',
        historyOutput,
        () => getActivityHistory(store, principal.userId, input),
        diagnostics,
      ),
  );
  server.registerTool(
    'restore_entry',
    {
      description:
        'Restore one user-selected deleted entry (list with deleted=only first; supply entryId, expectedVersion, and user match facts). Preserves history/recurring link without advancing schedules.',
      inputSchema: cachedSchema(restoreEntrySchema),
      outputSchema: cachedSchema(entryOutput),
      annotations: write,
      _meta: writeSecurity,
    },
    (input) =>
      toolResult(
        principal,
        'ledger:write',
        entryOutput,
        async () => ({ entry: await restoreEntry(store, principal.userId, input) }),
        diagnostics,
      ),
  );
  server.registerTool(
    'get_preferences',
    {
      description:
        'Read the user-approved default currency (null means ask the user) and version. Timezone is America/Mexico_City.',
      inputSchema: cachedSchema(empty),
      outputSchema: cachedSchema(preferencesOutput),
      annotations: read,
      _meta: readSecurity,
    },
    () =>
      toolResult(
        principal,
        'ledger:read',
        preferencesOutput,
        () => getPreferences(store, principal.userId),
        diagnostics,
      ),
  );
  server.registerTool(
    'set_preferences',
    {
      description:
        'Save or clear default currency only on explicit user request (read version first; 0 creates initial preference). Never infer from transactions or country.',
      inputSchema: cachedSchema(setPreferencesSchema),
      outputSchema: cachedSchema(savedPreferencesOutput),
      annotations: write,
      _meta: writeSecurity,
    },
    (input) =>
      toolResult(
        principal,
        'ledger:write',
        savedPreferencesOutput,
        async () => ({ preferences: await setPreferences(store, principal.userId, input) }),
        diagnostics,
      ),
  );
  server.registerTool(
    'set_monthly_budget',
    {
      description:
        'On explicit user request: set or archive (active=false) a YYYY-MM category/currency spending limit using current version (0 for new). No rollovers, alerts, or ledger writes.',
      inputSchema: cachedSchema(setBudgetSchema),
      outputSchema: cachedSchema(savedBudgetOutput),
      annotations: write,
      _meta: writeSecurity,
    },
    (input) =>
      toolResult(
        principal,
        'ledger:write',
        savedBudgetOutput,
        async () => ({ budget: await setMonthlyBudget(store, principal.userId, input) }),
        diagnostics,
      ),
  );
  server.registerTool(
    'list_monthly_budgets',
    {
      description:
        'Compare monthly category budgets with live recorded expenses (spentAmount includes automatic unverifiedAmount; excludes income/deleted/savings).',
      inputSchema: cachedSchema(listBudgetsSchema),
      outputSchema: cachedSchema(budgetsOutput),
      annotations: read,
      _meta: readSecurity,
    },
    (input) =>
      toolResult(
        principal,
        'ledger:read',
        budgetsOutput,
        () => listMonthlyBudgets(store, principal.userId, input),
        diagnostics,
      ),
  );
  server.registerTool(
    'export_backup',
    {
      description:
        'Export bounded live pages of any backup dataset (entries, recurring, goals, budgets, preferences, categories, entry_history, planning_history, account_history), following nextCursor until null. Excludes login credentials.',
      inputSchema: cachedSchema(backupSchema),
      outputSchema: cachedSchema(backupOutput),
      annotations: read,
      _meta: readSecurity,
    },
    (input) =>
      toolResult(
        principal,
        'ledger:read',
        backupOutput,
        () => exportBackup(store, principal.userId, input),
        diagnostics,
      ),
  );
}
