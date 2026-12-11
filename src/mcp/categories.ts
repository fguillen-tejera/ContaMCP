import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { Diagnostics } from '../diagnostics';
import {
  archiveCategorySchema,
  createCategorySchema,
  defaultCategorySchema,
  listCategoriesSchema,
  updateCategorySchema,
} from '../domain/category';
import { reclassifyEntriesSchema } from '../domain/expense';
import { reclassifyEntries } from '../expenses/service';
import type { LedgerStore } from '../expenses/store';
import {
  archiveCategory,
  createCategory,
  listCategories,
  updateCategory,
} from '../planning/categories';
import {
  customCategoryResponseSchema,
  ledgerSecurity,
  readAnnotations,
  reclassificationResponseSchema,
  writeAnnotations,
} from './contracts';
import { toolResult, type Principal } from './results';

const listCategoriesOutput = z.object({
  defaults: z.array(defaultCategorySchema),
  custom: z.array(customCategoryResponseSchema),
});

const categoryOutput = z.object({
  category: customCategoryResponseSchema,
});

const destructiveWrite = { ...writeAnnotations, destructiveHint: true };

export function registerCategories(
  server: McpServer,
  store: LedgerStore,
  principal: Principal,
  diagnostics?: Diagnostics,
) {
  server.registerTool(
    'list_categories',
    {
      description:
        "List built-in default categories and the signed-in user's custom categories with their descriptions. Call once in a conversation before categorizing when custom categories may exist. Custom category descriptions clarify what belongs in each category. Set includeArchived=true to inspect archived custom categories.",
      inputSchema: listCategoriesSchema,
      outputSchema: listCategoriesOutput,
      annotations: readAnnotations,
      _meta: ledgerSecurity('ledger:read'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:read',
        listCategoriesOutput,
        () => listCategories(store, principal.userId, input),
        diagnostics,
      ),
  );
  server.registerTool(
    'create_category',
    {
      description:
        'Create a user-defined custom category only when explicitly requested or after the user confirms a suggestion. Never auto-create categories silently. key is an immutable lowercase slug (derived from name when omitted); name and description can be updated later. Include a concise description explaining what belongs in the category to improve future categorization. Audited and retry-safe.',
      inputSchema: createCategorySchema,
      outputSchema: categoryOutput,
      annotations: writeAnnotations,
      _meta: ledgerSecurity('ledger:write'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:write',
        categoryOutput,
        async () => ({ category: await createCategory(store, principal.userId, input) }),
        diagnostics,
      ),
  );
  server.registerTool(
    'update_category',
    {
      description:
        'Rename a custom category, edit its description, or reactivate an archived category only on explicit user request. List categories first and supply categoryId and current expectedVersion. Built-in default categories cannot be edited. Renaming preserves the immutable key and all historical entries, budgets, and audit history. Audited and retry-safe.',
      inputSchema: updateCategorySchema,
      outputSchema: categoryOutput,
      annotations: destructiveWrite,
      _meta: ledgerSecurity('ledger:write'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:write',
        categoryOutput,
        async () => ({ category: await updateCategory(store, principal.userId, input) }),
        diagnostics,
      ),
  );
  server.registerTool(
    'archive_category',
    {
      description:
        'Archive a custom category only on explicit user request, retiring it from new entries, budgets, and schedules without losing historical data or reports. List categories first and supply categoryId and current expectedVersion. Built-in default categories cannot be archived. Blocked if active recurring schedules still use the category; update or pause those schedules first. Audited and retry-safe.',
      inputSchema: archiveCategorySchema,
      outputSchema: categoryOutput,
      annotations: destructiveWrite,
      _meta: ledgerSecurity('ledger:write'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:write',
        categoryOutput,
        async () => ({ category: await archiveCategory(store, principal.userId, input) }),
        diagnostics,
      ),
  );
  server.registerTool(
    'reclassify_entries',
    {
      description:
        "Move 1 to 25 explicitly listed live entries to an active default or custom category in one atomic audited batch. List matching entries first, confirm the target set with the user unless explicitly requested, and supply every selected entryId and current expectedVersion. Entries already in the target category are skipped. Preserves each entry's audit history. Retry with the same key and identical input.",
      inputSchema: reclassifyEntriesSchema,
      outputSchema: reclassificationResponseSchema,
      annotations: destructiveWrite,
      _meta: ledgerSecurity('ledger:write'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:write',
        reclassificationResponseSchema,
        () => reclassifyEntries(store, principal.userId, input),
        diagnostics,
      ),
  );
}
