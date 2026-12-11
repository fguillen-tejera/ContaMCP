import { afterEach, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/client';
import { z } from 'zod';
import { ledgerStore, verifyAuditChain } from '../src/db/ledger';
import {
  DEFAULT_CATEGORIES,
  defaultCategorySchema,
  MAX_ACTIVE_CUSTOM_CATEGORIES,
} from '../src/domain/category';
import { createExpenseSchema } from '../src/domain/expense';
import {
  createExpense,
  deleteExpense,
  reclassifyEntries,
  updateExpense,
} from '../src/expenses/service';
import {
  customCategoryResponseSchema,
  entryResponseSchema,
  reclassificationResponseSchema,
} from '../src/mcp/contracts';
import { archiveCategory, createCategory, updateCategory } from '../src/planning/categories';
import { createRecurring, updateRecurring } from '../src/planning/recurring';
import { bindings, connect, expenseInput, principal } from './helpers';

const now = new Date('2026-10-23T18:00:00Z');
const key = () => crypto.randomUUID();
const clients: Client[] = [];

afterEach(async () => {
  while (clients.length) await clients.pop()?.close();
});

async function account(scopes?: string[]) {
  const env = bindings();
  const user = await principal(env, scopes);
  const client = await connect(env, user.token);
  clients.push(client);
  const store = ledgerStore(env.DB);
  return {
    env,
    user,
    client,
    store,
    create: (overrides: Record<string, unknown> = {}) =>
      createExpense(
        store,
        user.userId,
        createExpenseSchema.parse(expenseInput({ date: '2026-10-23', ...overrides })),
        now,
      ),
  };
}

describe('custom categories and bulk reclassification', () => {
  it('lists defaults, creates custom categories with descriptions, renames preserving key/audit, and archives/reactivates', async () => {
    const { env, user, client, create } = await account();

    const initial = await client.callTool({ name: 'list_categories', arguments: {} });
    expect(initial.isError).not.toBe(true);
    const initialParsed = z
      .object({
        defaults: z.array(defaultCategorySchema),
        custom: z.array(customCategoryResponseSchema),
      })
      .parse(initial.structuredContent);
    expect(initialParsed.defaults).toHaveLength(DEFAULT_CATEGORIES.length);
    expect(initialParsed.custom).toEqual([]);

    // Create with derived slug from Spanish/accented name + description
    const createKey = key();
    const created = await client.callTool({
      name: 'create_category',
      arguments: {
        name: 'Seguros médicos',
        description: 'Health, car, and family insurance policies and premiums.',
        idempotencyKey: createKey,
      },
    });
    expect(created.isError).not.toBe(true);
    const category = z
      .object({ category: customCategoryResponseSchema })
      .parse(created.structuredContent).category;
    expect(category).toMatchObject({
      key: 'seguros_medicos',
      name: 'Seguros médicos',
      description: 'Health, car, and family insurance policies and premiums.',
      active: true,
      version: 1,
    });

    // Idempotent retry returns identical receipt; changed payload fails
    const retried = await client.callTool({
      name: 'create_category',
      arguments: {
        name: 'Seguros médicos',
        description: 'Health, car, and family insurance policies and premiums.',
        idempotencyKey: createKey,
      },
    });
    expect(retried.structuredContent).toEqual(created.structuredContent);
    const keyConflict = await client.callTool({
      name: 'create_category',
      arguments: {
        name: 'Different',
        idempotencyKey: createKey,
      },
    });
    expect(keyConflict.structuredContent).toMatchObject({
      error: { code: 'IDEMPOTENCY_CONFLICT' },
    });

    // Collisions with built-in keys/names and duplicate custom names are rejected
    expect(
      (
        await client.callTool({
          name: 'create_category',
          arguments: { name: 'Custom Food', key: 'food_drink', idempotencyKey: key() },
        })
      ).structuredContent,
    ).toMatchObject({ error: { code: 'CONFLICT' } });
    expect(
      (
        await client.callTool({
          name: 'create_category',
          arguments: { name: 'Food & drinks', key: 'food_custom', idempotencyKey: key() },
        })
      ).structuredContent,
    ).toMatchObject({ error: { code: 'CONFLICT' } });
    expect(
      (
        await client.callTool({
          name: 'create_category',
          arguments: { name: 'seguros medicos', key: 'other_key', idempotencyKey: key() },
        })
      ).structuredContent,
    ).toMatchObject({ error: { code: 'CONFLICT' } });

    // Record entry & budget using the new custom category
    const entry = await create({
      description: 'Seguro de Sofi',
      amount: '23074.00',
      category: 'seguros_medicos',
    });
    expect(entry.category).toBe('seguros_medicos');

    const budgetCall = await client.callTool({
      name: 'set_monthly_budget',
      arguments: {
        month: '2026-10',
        category: 'seguros_medicos',
        currency: 'MXN',
        limitAmount: '25000.00',
        expectedVersion: 0,
        idempotencyKey: key(),
      },
    });
    expect(budgetCall.isError).not.toBe(true);

    // Rename & update description: key stays immutable, version increments, audit chain stays valid
    const renamed = await client.callTool({
      name: 'update_category',
      arguments: {
        categoryId: category.id,
        expectedVersion: 1,
        changes: {
          name: 'Insurance & Policies',
          description: 'All family insurance policies.',
        },
        idempotencyKey: key(),
      },
    });
    expect(renamed.isError).not.toBe(true);
    expect(renamed.structuredContent).toMatchObject({
      category: {
        id: category.id,
        key: 'seguros_medicos',
        name: 'Insurance & Policies',
        description: 'All family insurance policies.',
        active: true,
        version: 2,
      },
    });

    // Stale version fails
    expect(
      (
        await client.callTool({
          name: 'update_category',
          arguments: {
            categoryId: category.id,
            expectedVersion: 1,
            changes: { name: 'Stale' },
            idempotencyKey: key(),
          },
        })
      ).structuredContent,
    ).toMatchObject({ error: { code: 'CONFLICT' } });

    // Report and budgets still match historical entry under the immutable key
    const report = await client.callTool({
      name: 'get_ledger_report',
      arguments: { from: '2026-10-01', to: '2026-10-31', groupBy: 'category' },
    });
    expect(report.structuredContent).toMatchObject({
      current: {
        groups: [
          expect.objectContaining({
            bucket: 'seguros_medicos',
            amount: '23074.00',
            count: 1,
          }),
        ],
      },
    });
    const budgets = await client.callTool({
      name: 'list_monthly_budgets',
      arguments: { month: '2026-10' },
    });
    expect(budgets.structuredContent).toMatchObject({
      budgets: [
        expect.objectContaining({
          category: 'seguros_medicos',
          spentAmount: '23074.00',
          remainingAmount: '1926.00',
        }),
      ],
    });

    // Archive category
    const archived = await client.callTool({
      name: 'archive_category',
      arguments: {
        categoryId: category.id,
        expectedVersion: 2,
        idempotencyKey: key(),
      },
    });
    expect(archived.structuredContent).toMatchObject({
      category: { id: category.id, active: false, version: 3 },
    });

    // Hidden from default list, visible with includeArchived: true
    expect(
      (await client.callTool({ name: 'list_categories', arguments: {} })).structuredContent,
    ).toMatchObject({ custom: [] });
    expect(
      (
        await client.callTool({
          name: 'list_categories',
          arguments: { includeArchived: true },
        })
      ).structuredContent,
    ).toMatchObject({ custom: [{ id: category.id, active: false, version: 3 }] });

    // New entries & active budgets on archived category are rejected
    expect(
      (
        await client.callTool({
          name: 'create_entry',
          arguments: {
            type: 'expense',
            description: 'Another policy',
            amount: '100.00',
            currency: 'MXN',
            date: '2026-10-23',
            category: 'seguros_medicos',
            idempotencyKey: key(),
          },
        })
      ).structuredContent,
    ).toMatchObject({ error: { code: 'CONFLICT' } });
    expect(
      (
        await client.callTool({
          name: 'set_monthly_budget',
          arguments: {
            month: '2026-11',
            category: 'seguros_medicos',
            currency: 'MXN',
            limitAmount: '1000.00',
            expectedVersion: 0,
            idempotencyKey: key(),
          },
        })
      ).structuredContent,
    ).toMatchObject({ error: { code: 'CONFLICT' } });

    // Historical entry in archived category remains readable, editable (non-category), deletable, and restorable
    const edited = await client.callTool({
      name: 'update_entry',
      arguments: {
        entryId: entry.id,
        expectedVersion: 1,
        match: { description: 'Seguro de Sofi' },
        changes: { amount: '23100.00' },
        idempotencyKey: key(),
      },
    });
    expect(edited.isError).not.toBe(true);
    const deleted = await client.callTool({
      name: 'delete_entry',
      arguments: {
        entryId: entry.id,
        expectedVersion: 2,
        match: { description: 'Seguro de Sofi' },
        idempotencyKey: key(),
      },
    });
    expect(deleted.isError).not.toBe(true);
    const restored = await client.callTool({
      name: 'restore_entry',
      arguments: {
        entryId: entry.id,
        expectedVersion: 3,
        match: { description: 'Seguro de Sofi' },
        idempotencyKey: key(),
      },
    });
    expect(restored.isError).not.toBe(true);

    // Archiving an existing budget for the archived category is still allowed
    const archivedBudget = await client.callTool({
      name: 'set_monthly_budget',
      arguments: {
        month: '2026-10',
        category: 'seguros_medicos',
        currency: 'MXN',
        limitAmount: '25000.00',
        active: false,
        expectedVersion: 1,
        idempotencyKey: key(),
      },
    });
    expect(archivedBudget.isError).not.toBe(true);

    // Creating a new category with the archived key tells caller to reactivate instead
    expect(
      (
        await client.callTool({
          name: 'create_category',
          arguments: { name: 'Seguros médicos', idempotencyKey: key() },
        })
      ).structuredContent,
    ).toMatchObject({ error: { code: 'CONFLICT' } });

    // Reactivate via update_category
    const reactivated = await client.callTool({
      name: 'update_category',
      arguments: {
        categoryId: category.id,
        expectedVersion: 3,
        changes: { active: true },
        idempotencyKey: key(),
      },
    });
    expect(reactivated.structuredContent).toMatchObject({
      category: { id: category.id, active: true, version: 4 },
    });

    // Category activity history records all 4 versions
    const history = await client.callTool({
      name: 'get_activity_history',
      arguments: { kind: 'category', entityId: category.id },
    });
    expect(history.structuredContent).toMatchObject({
      activity: [
        { version: 1, details: { operation: 'create_category' } },
        { version: 2, details: { operation: 'update_category' } },
        { version: 3, details: { operation: 'archive_category' } },
        { version: 4, details: { operation: 'reactivate_category' } },
      ],
      nextAfterVersion: null,
    });
    expect(await verifyAuditChain(env.DB, user.userId)).toEqual({ valid: true, checked: 4 });
  });

  it('blocks archiving a category used by active recurring schedules and blocks resuming with an archived category', async () => {
    const { store, user, client } = await account();
    const cat = await createCategory(
      store,
      user.userId,
      { name: 'Insurance', description: 'Policies', idempotencyKey: key() },
      now,
    );
    const schedule = await createRecurring(
      store,
      user.userId,
      {
        description: 'Seguro auto',
        type: 'expense',
        amount: '1500.00',
        currency: 'MXN',
        category: cat.key,
        interval: 'monthly',
        firstDate: '2026-10-25',
        idempotencyKey: key(),
      },
      now,
    );

    const blocked = await client.callTool({
      name: 'archive_category',
      arguments: { categoryId: cat.id, expectedVersion: 1, idempotencyKey: key() },
    });
    expect(blocked.isError).toBe(true);
    expect(blocked.structuredContent).toMatchObject({
      error: {
        code: 'CONFLICT',
        blockingRecurring: [
          { id: schedule.id, description: 'Seguro auto', nextDate: '2026-10-25' },
        ],
      },
    });

    // Pause schedule -> archive now succeeds
    const paused = await updateRecurring(
      store,
      user.userId,
      {
        recurringId: schedule.id,
        expectedVersion: 1,
        changes: { active: false },
        idempotencyKey: key(),
      },
      now,
    );
    const archived = await archiveCategory(
      store,
      user.userId,
      { categoryId: cat.id, expectedVersion: 1, idempotencyKey: key() },
      now,
    );
    expect(archived.active).toBe(false);

    // Resuming paused schedule while category is archived fails until category changes
    await expect(
      updateRecurring(
        store,
        user.userId,
        {
          recurringId: paused.id,
          expectedVersion: paused.version,
          changes: { active: true, nextDate: '2026-11-01' },
          idempotencyKey: key(),
        },
        now,
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    const resumed = await updateRecurring(
      store,
      user.userId,
      {
        recurringId: paused.id,
        expectedVersion: paused.version,
        changes: { active: true, nextDate: '2026-11-01', category: 'bills_services' },
        idempotencyKey: key(),
      },
      now,
    );
    expect(resumed.active).toBe(true);
    expect(resumed.category).toBe('bills_services');
  });

  it('reclassifies entries atomically with hash-chained audit receipts, idempotent replay, and rollback on conflict', async () => {
    const { env, store, user, client, create } = await account();
    const other = await account();

    const insurance = await createCategory(
      store,
      user.userId,
      { name: 'Insurance', description: 'Policies and premiums', idempotencyKey: key() },
      now,
    );
    const e1 = await create({
      description: 'Seguro de Sofi',
      amount: '23074.00',
      category: 'bills_services',
    });
    const e2 = await create({
      description: 'Seguro dental',
      amount: '1200.00',
      category: 'health',
    });
    const e3 = await create({
      description: 'Seguro auto',
      amount: '9500.00',
      category: insurance.key,
    });
    const deleted = await create({
      description: 'Old policy',
      amount: '500.00',
      category: 'bills_services',
    });
    await deleteExpense(
      store,
      user.userId,
      {
        expenseId: deleted.id,
        expectedVersion: deleted.version,
        match: { description: 'Old policy' },
        idempotencyKey: key(),
      },
      now,
    );
    const foreign = await other.create({
      description: 'Other user policy',
      amount: '300.00',
      category: 'bills_services',
    });

    // Atomicity: stale version, deleted entry, or foreign entry fails the entire batch without touching e1
    await expect(
      reclassifyEntries(
        store,
        user.userId,
        {
          entries: [
            { entryId: e1.id, expectedVersion: 1 },
            { entryId: e2.id, expectedVersion: 99 },
          ],
          category: insurance.key,
          idempotencyKey: key(),
        },
        now,
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(
      reclassifyEntries(
        store,
        user.userId,
        {
          entries: [
            { entryId: e1.id, expectedVersion: 1 },
            { entryId: deleted.id, expectedVersion: 2 },
          ],
          category: insurance.key,
          idempotencyKey: key(),
        },
        now,
      ),
    ).rejects.toMatchObject({ code: 'ALREADY_DELETED' });
    await expect(
      reclassifyEntries(
        store,
        user.userId,
        {
          entries: [
            { entryId: e1.id, expectedVersion: 1 },
            { entryId: foreign.id, expectedVersion: 1 },
          ],
          category: insurance.key,
          idempotencyKey: key(),
        },
        now,
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await store.findExpense(user.userId, e1.id))?.category).toBe('bills_services');

    // Successful batch: moves e1 and e2, skips e3 (already in insurance)
    const batchKey = key();
    const move = await client.callTool({
      name: 'reclassify_entries',
      arguments: {
        entries: [
          { entryId: e1.id, expectedVersion: 1 },
          { entryId: e2.id, expectedVersion: 1 },
          { entryId: e3.id, expectedVersion: 1 },
        ],
        category: insurance.key,
        idempotencyKey: batchKey,
      },
    });
    expect(move.isError).not.toBe(true);
    const parsed = reclassificationResponseSchema.parse(move.structuredContent);
    expect(parsed.category).toBe('insurance');
    expect(parsed.updatedCount).toBe(2);
    expect(parsed.skippedCount).toBe(1);
    expect(parsed.entries.map((entry) => [entry.id, entry.category, entry.version])).toEqual([
      [e1.id, 'insurance', 2],
      [e2.id, 'insurance', 2],
    ]);
    // Skipped entry stays at version 1
    expect((await store.findExpense(user.userId, e3.id))?.version).toBe(1);

    // Subsequent edit on e1 does not break idempotent replay of the original reclassification receipt
    await updateExpense(
      store,
      user.userId,
      {
        expenseId: e1.id,
        expectedVersion: 2,
        match: { description: 'Seguro de Sofi' },
        changes: { description: 'Seguro de Sofi anual' },
        idempotencyKey: key(),
      },
      now,
    );
    const replay = await client.callTool({
      name: 'reclassify_entries',
      arguments: {
        entries: [
          { entryId: e1.id, expectedVersion: 1 },
          { entryId: e2.id, expectedVersion: 1 },
          { entryId: e3.id, expectedVersion: 1 },
        ],
        category: insurance.key,
        idempotencyKey: batchKey,
      },
    });
    expect(replay.structuredContent).toEqual(move.structuredContent);
    expect(
      (
        await client.callTool({
          name: 'reclassify_entries',
          arguments: {
            entries: [{ entryId: e2.id, expectedVersion: 2 }],
            category: 'other',
            idempotencyKey: batchKey,
          },
        })
      ).structuredContent,
    ).toMatchObject({ error: { code: 'IDEMPOTENCY_CONFLICT' } });

    // Audit chain across all entries (including reclassified ones) is cryptographically intact
    expect(await verifyAuditChain(env.DB, user.userId)).toEqual({ valid: true, checked: 8 });

    // Activity history on e1 shows create -> reclassify -> update
    const entryHistory = await client.callTool({
      name: 'get_activity_history',
      arguments: { kind: 'entry', entityId: e1.id },
    });
    expect(entryHistory.structuredContent).toMatchObject({
      activity: [
        { version: 1, after: { category: 'bills_services' } },
        {
          version: 2,
          before: { category: 'bills_services' },
          after: { category: 'insurance' },
        },
        { version: 3, after: { description: 'Seguro de Sofi anual', category: 'insurance' } },
      ],
    });
  });

  it('isolates custom categories across owners, enforces the active cap, and works with legacy expense tools', async () => {
    const ownerA = await account();
    const ownerB = await account();
    const catA = await createCategory(
      ownerA.store,
      ownerA.user.userId,
      {
        name: 'Personal allowances',
        description: 'Discretionary partner allowance',
        idempotencyKey: key(),
      },
      now,
    );

    // Owner B cannot see, update, archive, or use Owner A's custom category
    expect(
      (await ownerB.client.callTool({ name: 'list_categories', arguments: {} })).structuredContent,
    ).toMatchObject({ custom: [] });
    expect(
      (
        await ownerB.client.callTool({
          name: 'update_category',
          arguments: {
            categoryId: catA.id,
            expectedVersion: 1,
            changes: { name: 'Hijacked' },
            idempotencyKey: key(),
          },
        })
      ).structuredContent,
    ).toMatchObject({ error: { code: 'NOT_FOUND' } });
    expect(
      (
        await ownerB.client.callTool({
          name: 'archive_category',
          arguments: { categoryId: catA.id, expectedVersion: 1, idempotencyKey: key() },
        })
      ).structuredContent,
    ).toMatchObject({ error: { code: 'NOT_FOUND' } });
    expect(
      (
        await ownerB.client.callTool({
          name: 'create_entry',
          arguments: {
            type: 'expense',
            description: 'Attempt',
            amount: '50.00',
            currency: 'MXN',
            date: '2026-10-23',
            category: catA.key,
            idempotencyKey: key(),
          },
        })
      ).structuredContent,
    ).toMatchObject({ error: { code: 'INVALID_INPUT' } });

    // Legacy create_expense works with the owner's custom category
    const legacyCreated = await ownerA.client.callTool({
      name: 'create_expense',
      arguments: expenseInput({ description: 'Partner allowance', category: catA.key }),
    });
    expect(legacyCreated.isError).not.toBe(true);
    expect(
      z.object({ expense: entryResponseSchema }).parse(legacyCreated.structuredContent).expense
        .category,
    ).toBe('personal_allowances');

    // Active custom category cap (50)
    let lastCreated = catA;
    for (let index = 2; index <= MAX_ACTIVE_CUSTOM_CATEGORIES; index += 1) {
      lastCreated = await createCategory(
        ownerA.store,
        ownerA.user.userId,
        { name: `Category ${index}`, key: `cat_${index}`, idempotencyKey: key() },
        now,
      );
    }
    await expect(
      createCategory(
        ownerA.store,
        ownerA.user.userId,
        { name: 'Category 51', key: 'cat_51', idempotencyKey: key() },
        now,
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' });

    // Archiving one frees a slot; creating another succeeds; reactivating archived one fails at cap
    const archived = await archiveCategory(
      ownerA.store,
      ownerA.user.userId,
      { categoryId: lastCreated.id, expectedVersion: 1, idempotencyKey: key() },
      now,
    );
    await createCategory(
      ownerA.store,
      ownerA.user.userId,
      { name: 'Category 51', key: 'cat_51', idempotencyKey: key() },
      now,
    );
    await expect(
      updateCategory(
        ownerA.store,
        ownerA.user.userId,
        {
          categoryId: archived.id,
          expectedVersion: archived.version,
          changes: { active: true },
          idempotencyKey: key(),
        },
        now,
      ),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
