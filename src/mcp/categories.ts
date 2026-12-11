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
  cachedSchema,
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
        'List built-in default and custom categories with descriptions (set includeArchived=true for archived ones). Call once when custom categories may exist.',
      inputSchema: cachedSchema(listCategoriesSchema),
      outputSchema: cachedSchema(listCategoriesOutput),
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
        'Create a custom category only on explicit user request/confirmation (never silently). Key is an immutable lowercase slug derived from name if omitted; include a concise description.',
      inputSchema: cachedSchema(createCategorySchema),
      outputSchema: cachedSchema(categoryOutput),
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
        'Rename a custom category, edit its description, or reactivate/archive it on explicit request using listed categoryId and expectedVersion. Key and history stay unchanged; defaults are read-only.',
      inputSchema: cachedSchema(updateCategorySchema),
      outputSchema: cachedSchema(categoryOutput),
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
        'Archive a custom category on explicit request using listed categoryId and expectedVersion (retires from new writes while keeping history). Blocked if active recurring schedules use it.',
      inputSchema: cachedSchema(archiveCategorySchema),
      outputSchema: cachedSchema(categoryOutput),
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
        'Atomically move 1–25 explicitly listed live entries (entryId + expectedVersion) to an active category on explicit request/confirmation. Skips entries already in target category.',
      inputSchema: cachedSchema(reclassifyEntriesSchema),
      outputSchema: cachedSchema(reclassificationResponseSchema),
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
