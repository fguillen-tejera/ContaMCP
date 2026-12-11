import { env } from 'cloudflare:workers';
import { applyD1Migrations } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { ledgerStore } from '../src/db/ledger';
import { requestHash } from '../src/domain/mutation';
import { createExpenseSchema } from '../src/domain/expense';
import { createExpense, listExpenses } from '../src/expenses/service';
import { createCategory } from '../src/planning/categories';

it('upgrades a populated pre-income database without changing ledger records or audit snapshots', async () => {
  for (const table of [
    'account_mutations',
    'user_categories',
    'monthly_budgets',
    'user_preferences',
    'planning_mutations',
    'recurring_entries',
    'savings_goals',
    'expense_mutations',
    'expenses',
    'users',
  ]) {
    await env.DB.exec(`DROP TABLE ${table}`);
  }
  const previous = env.TEST_MIGRATIONS.filter((migration) => migration.name < '0004');
  const latest = env.TEST_MIGRATIONS.filter((migration) => migration.name >= '0004');
  await applyD1Migrations(env.DB, previous, 'upgrade_test_migrations');
  const owner = crypto.randomUUID();
  const id = crypto.randomUUID();
  const snapshot = JSON.stringify({
    id,
    description: 'SYNTHETIC existing expense',
    amount: '450.00',
    amountMinor: '45000',
    currency: 'MXN',
    date: '2026-10-23',
    category: 'transport',
    version: 1,
    deletedAt: null,
    createdAt: '2026-10-23T12:00:00.000Z',
    updatedAt: '2026-10-23T12:00:00.000Z',
  });
  const originalInput = {
    description: 'SYNTHETIC existing expense',
    amount: '450.00',
    currency: 'MXN',
    date: '2026-10-23',
    category: 'transport',
    idempotencyKey: 'synthetic-existing-key',
  };
  const hash = await requestHash('create', originalInput);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO users (id, google_subject, created_at) VALUES (?, ?, ?)').bind(
      owner,
      'synthetic-upgrade-subject',
      '2026-10-23T12:00:00.000Z',
    ),
    env.DB.prepare(
      'INSERT INTO expenses (id, owner_id, description, amount_minor, currency, date, category, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      id,
      owner,
      'SYNTHETIC existing expense',
      45000,
      'MXN',
      '2026-10-23',
      'transport',
      1,
      '2026-10-23T12:00:00.000Z',
      '2026-10-23T12:00:00.000Z',
    ),
    env.DB.prepare(
      'INSERT INTO expense_mutations (owner_id, idempotency_key, request_hash, expense_id, version, after_json, entry_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      owner,
      'synthetic-existing-key',
      hash,
      id,
      1,
      snapshot,
      'synthetic-entry-hash',
      '2026-10-23T12:00:00.000Z',
    ),
  ]);
  const audit = await env.DB.prepare('SELECT * FROM expense_mutations').all();
  await applyD1Migrations(env.DB, latest, 'upgrade_test_migrations');
  expect(
    await env.DB.prepare(
      'SELECT type, recurring_id, occurrence_date, amount_minor FROM expenses WHERE id = ?',
    )
      .bind(id)
      .first(),
  ).toEqual({ type: 'expense', recurring_id: null, occurrence_date: null, amount_minor: 45000 });
  expect((await env.DB.prepare('SELECT * FROM expense_mutations').all()).results).toEqual(
    audit.results,
  );
  expect((await env.DB.prepare('PRAGMA foreign_key_check').all()).results).toEqual([]);
  const replayed = await createExpense(
    ledgerStore(env.DB),
    owner,
    createExpenseSchema.parse(originalInput),
  );
  expect(replayed).toMatchObject({
    id,
    type: 'expense',
    recurringId: null,
    occurrenceDate: null,
    version: 1,
  });
  expect(await env.DB.prepare('SELECT COUNT(*) n FROM expense_mutations').first('n')).toBe(1);
  const income = await createExpense(
    ledgerStore(env.DB),
    owner,
    createExpenseSchema.parse({
      type: 'income',
      description: 'Synthetic salary',
      amount: '1000',
      currency: 'MXN',
      date: '2026-10-23',
      category: 'other',
      idempotencyKey: crypto.randomUUID(),
    }),
  );
  expect(income.type).toBe('income');
  await applyD1Migrations(env.DB, latest, 'upgrade_test_migrations');
  expect(await env.DB.prepare('SELECT COUNT(*) n FROM expenses').first('n')).toBe(2);
  expect((await env.DB.prepare('PRAGMA foreign_key_check').all()).results).toEqual([]);
});

it('upgrades a populated pre-categories (0008) database preserving budgets, entries, and audit rows', async () => {
  for (const table of [
    'account_mutations',
    'user_categories',
    'monthly_budgets',
    'user_preferences',
    'planning_mutations',
    'recurring_entries',
    'savings_goals',
    'expense_mutations',
    'expenses',
    'users',
  ]) {
    await env.DB.exec(`DROP TABLE ${table}`);
  }
  const through0008 = env.TEST_MIGRATIONS.filter((migration) => migration.name < '0009');
  const latest = env.TEST_MIGRATIONS.filter((migration) => migration.name >= '0009');
  await applyD1Migrations(env.DB, through0008, 'upgrade_0008_migrations');
  const owner = crypto.randomUUID();
  const expenseId = crypto.randomUUID();
  const budgetId = crypto.randomUUID();
  const ts = '2026-10-23T12:00:00.000Z';
  const budgetSnapshot = JSON.stringify({
    id: budgetId,
    month: '2026-10',
    category: 'bills_services',
    currency: 'MXN',
    limitAmount: '5000.00',
    active: true,
    version: 1,
    createdAt: ts,
    updatedAt: ts,
  });
  await env.DB.batch([
    env.DB.prepare('INSERT INTO users (id, google_subject, created_at) VALUES (?, ?, ?)').bind(
      owner,
      'synthetic-0008-subject',
      ts,
    ),
    env.DB.prepare(
      'INSERT INTO expenses (id, owner_id, description, amount_minor, currency, date, category, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(
      expenseId,
      owner,
      'Póliza Seguro',
      2307400,
      'MXN',
      '2026-10-23',
      'bills_services',
      1,
      ts,
      ts,
    ),
    env.DB.prepare(
      'INSERT INTO expense_mutations (owner_id, idempotency_key, request_hash, expense_id, version, after_json, prev_hash, entry_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(owner, 'exp-key-01', 'hash-exp', expenseId, 1, '{}', null, 'entry-hash-1', ts),
    env.DB.prepare(
      'INSERT INTO monthly_budgets (id, owner_id, month, category, currency, amount_minor, active, version, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(budgetId, owner, '2026-10', 'bills_services', 'MXN', 500000, 1, 1, ts, ts),
    env.DB.prepare(
      'INSERT INTO account_mutations (owner_id, idempotency_key, request_hash, kind, entity_id, version, before_json, after_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(owner, 'budget-key-01', 'hash-budget', 'budget', budgetId, 1, null, budgetSnapshot, ts),
  ]);
  const beforeExpMutations = await env.DB.prepare('SELECT * FROM expense_mutations').all();
  const beforeAccountMutations = await env.DB.prepare('SELECT * FROM account_mutations').all();

  await applyD1Migrations(env.DB, latest, 'upgrade_0008_migrations');
  expect((await env.DB.prepare('PRAGMA foreign_key_check').all()).results).toEqual([]);
  expect((await env.DB.prepare('SELECT * FROM expense_mutations').all()).results).toEqual(
    beforeExpMutations.results,
  );
  expect((await env.DB.prepare('SELECT * FROM account_mutations').all()).results).toEqual(
    beforeAccountMutations.results,
  );

  const store = ledgerStore(env.DB);
  const category = await createCategory(store, owner, {
    name: 'Insurance',
    description: 'Policies and premiums',
    idempotencyKey: crypto.randomUUID(),
  });
  const created = await createExpense(
    store,
    owner,
    createExpenseSchema.parse({
      description: 'Poliza dental anual',
      amount: '1200.00',
      currency: 'MXN',
      date: '2026-10-24',
      category: category.key,
      idempotencyKey: crypto.randomUUID(),
    }),
  );
  expect(created.category).toBe('insurance');
  // Migration 0010 backfills description_norm so pre-existing accented rows match normalized search.
  expect((await listExpenses(store, owner, { query: 'poliza' })).expenses.map((e) => e.id)).toEqual(
    [created.id, expenseId],
  );
  // Partial entry_recurring_occurrence index still rejects duplicate occurrences while ignoring NULLs.
  await env.DB.prepare(
    `INSERT INTO expenses (id, owner_id, description, description_norm, amount_minor, currency, date, category, recurring_id, occurrence_date, version, created_at, updated_at)
     VALUES (?, ?, 'Renta', 'renta', 1000, 'MXN', '2026-10-24', 'home', 'rec-1', '2026-10-24', 1, ?, ?)`,
  )
    .bind(crypto.randomUUID(), owner, ts, ts)
    .run();
  await expect(
    env.DB.prepare(
      `INSERT INTO expenses (id, owner_id, description, description_norm, amount_minor, currency, date, category, recurring_id, occurrence_date, version, created_at, updated_at)
       VALUES (?, ?, 'Renta', 'renta', 1000, 'MXN', '2026-10-24', 'home', 'rec-1', '2026-10-24', 1, ?, ?)`,
    )
      .bind(crypto.randomUUID(), owner, ts, ts)
      .run(),
  ).rejects.toThrow();
});
