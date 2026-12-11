import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { Diagnostics } from '../diagnostics';
import {
  cancelRecurringSchema,
  confirmRecurringSchema,
  createRecurringSchema,
  listRecurringSchema,
  skipRecurringSchema,
  updateRecurringSchema,
} from '../domain/planning';
import type { LedgerStore } from '../expenses/store';
import {
  cancelRecurring,
  confirmRecurring,
  createRecurring,
  listRecurring,
  skipRecurring,
  updateRecurring,
} from '../planning/recurring';
import {
  cachedSchema,
  entryOutput,
  ledgerSecurity,
  readAnnotations,
  recurringResponseSchema,
  writeAnnotations,
} from './contracts';
import { type Principal, toolResult } from './results';

const createRecurringEntryInputSchema = createRecurringSchema.extend({
  automatic: z.boolean().optional(),
});

const recurringOutput = z.object({ recurring: recurringResponseSchema });

const listRecurringEntriesOutputSchema = z.object({
  recurring: z.array(recurringResponseSchema.extend({ due: z.boolean() })),
  nextAfterId: z.string().nullable(),
  nextAfterDate: z.string().nullable(),
});

export function registerRecurring(
  server: McpServer,
  store: LedgerStore,
  principal: Principal,
  diagnostics?: Diagnostics,
) {
  server.registerTool(
    'create_recurring_entry',
    {
      description:
        'Create a user-established recurring income/expense schedule (automatic=true by default; automatic=false on user request). Hourly job logs due occurrences as automatic/unverified. No money moves or reminders sent.',
      inputSchema: cachedSchema(createRecurringEntryInputSchema),
      outputSchema: cachedSchema(recurringOutput),
      annotations: writeAnnotations,
      _meta: ledgerSecurity('ledger:write'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:write',
        recurringOutput,
        async () => ({ recurring: await createRecurring(store, principal.userId, input) }),
        diagnostics,
      ),
  );
  server.registerTool(
    'list_recurring_entries',
    {
      description:
        'List recurring schedules ordered by nextDate then ID (with Mexico City due flag and needsReview for duplicate-blocked items). Page with nextAfterId + nextAfterDate; filter list_entries by recurringId for payment history.',
      inputSchema: cachedSchema(listRecurringSchema),
      outputSchema: cachedSchema(listRecurringEntriesOutputSchema),
      annotations: readAnnotations,
      _meta: ledgerSecurity('ledger:read'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:read',
        listRecurringEntriesOutputSchema,
        () => listRecurring(store, principal.userId, input),
        diagnostics,
      ),
  );
  server.registerTool(
    'confirm_recurring_payment',
    {
      description:
        'Confirm a user-reported recurring payment: reconcile an automatic entry in place (existingEntryId, expectedEntryVersion, occurrenceDate, actual amount/paidDate), link an existing manual entry, or record and advance nextDate once.',
      inputSchema: cachedSchema(confirmRecurringSchema),
      outputSchema: cachedSchema(entryOutput),
      annotations: { ...writeAnnotations, destructiveHint: true },
      _meta: ledgerSecurity('ledger:write'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:write',
        entryOutput,
        async () => ({ entry: await confirmRecurring(store, principal.userId, input) }),
        diagnostics,
      ),
  );
  server.registerTool(
    'cancel_recurring_entry',
    {
      description:
        'Stop tracking a listed recurring schedule using current expectedVersion (does not cancel merchant billing or delete past entries).',
      inputSchema: cachedSchema(cancelRecurringSchema),
      outputSchema: cachedSchema(recurringOutput),
      annotations: { ...writeAnnotations, destructiveHint: true },
      _meta: ledgerSecurity('ledger:write'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:write',
        recurringOutput,
        async () => ({ recurring: await cancelRecurring(store, principal.userId, input) }),
        diagnostics,
      ),
  );
  server.registerTool(
    'update_recurring_entry',
    {
      description:
        'Update a listed recurring schedule’s terms, automatic mode, or active status using current expectedVersion. Resuming or enabling automatic requires nextDate today or later; changing nextDate resets the billing anchor.',
      inputSchema: cachedSchema(updateRecurringSchema),
      outputSchema: cachedSchema(recurringOutput),
      annotations: { ...writeAnnotations, destructiveHint: true },
      _meta: ledgerSecurity('ledger:write'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:write',
        recurringOutput,
        async () => ({ recurring: await updateRecurring(store, principal.userId, input) }),
        diagnostics,
      ),
  );
  server.registerTool(
    'skip_recurring_occurrence',
    {
      description:
        'Skip the listed next unrecorded occurrence (occurrenceDate=nextDate, current expectedVersion) without creating an entry. Delete already auto-recorded entries directly instead of skipping.',
      inputSchema: cachedSchema(skipRecurringSchema),
      outputSchema: cachedSchema(recurringOutput),
      annotations: { ...writeAnnotations, destructiveHint: true },
      _meta: ledgerSecurity('ledger:write'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:write',
        recurringOutput,
        async () => ({ recurring: await skipRecurring(store, principal.userId, input) }),
        diagnostics,
      ),
  );
}
