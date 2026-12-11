import { describe, expect, it } from 'vitest';
import { identityOwner } from '../src/db/identity';
import { ledgerStore, verifyAuditChain } from '../src/db/ledger';
import { createExpenseSchema } from '../src/domain/expense';
import {
  createExpense,
  deleteExpense,
  listExpenses,
  reclassifyEntries,
  restoreEntry,
  updateExpense,
} from '../src/expenses/service';
import { createCategory } from '../src/planning/categories';
import { bindings, expenseInput, principal } from './helpers';

async function correctedEntry() {
  const env = bindings();
  const user = await principal(env);
  const store = ledgerStore(env.DB);
  const entry = await createExpense(store, user.userId, createExpenseSchema.parse(expenseInput()));
  await updateExpense(store, user.userId, {
    expenseId: entry.id,
    expectedVersion: 1,
    match: { description: entry.description },
    changes: { amount: '451.00' },
    idempotencyKey: crypto.randomUUID(),
  });
  return { env, user, entry };
}

describe('audit integrity', () => {
  it('preserves hashes of legacy snapshots while comparing newer schema defaults', async () => {
    const env = bindings();
    const user = await principal(env);
    const legacy = {
      id: '00000000-0000-4000-8000-000000000001',
      description: 'SYNTHETIC legacy audit',
      amount: '450.00',
      amountMinor: '45000',
      currency: 'MXN',
      date: '2026-10-23',
      category: 'transport',
      version: 1,
      deletedAt: null,
      createdAt: '2026-10-23T12:00:00.000Z',
      updatedAt: '2026-10-23T12:00:00.000Z',
    };
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO expenses (id, owner_id, description, amount_minor, currency, date, category, version, created_at, updated_at) VALUES (?, ?, ?, 45000, 'MXN', '2026-10-23', 'transport', 1, ?, ?)",
      ).bind(legacy.id, user.userId, legacy.description, legacy.createdAt, legacy.updatedAt),
      env.DB.prepare(
        'INSERT INTO expense_mutations (owner_id, idempotency_key, request_hash, expense_id, version, after_json, entry_hash, created_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)',
      ).bind(
        user.userId,
        'legacy-create-01',
        'synthetic-request-hash',
        legacy.id,
        JSON.stringify(legacy),
        '1ebb72ae4e9a149b30fc007ab9231fac84ff3e05c8bd72ef64ecea74ed1933bc',
        legacy.updatedAt,
      ),
    ]);
    expect(await verifyAuditChain(env.DB, user.userId)).toEqual({ valid: true, checked: 1 });
    await updateExpense(ledgerStore(env.DB), user.userId, {
      expenseId: legacy.id,
      expectedVersion: 1,
      match: { description: legacy.description },
      changes: { amount: '451.00' },
      idempotencyKey: crypto.randomUUID(),
    });
    expect(await verifyAuditChain(env.DB, user.userId)).toEqual({ valid: true, checked: 2 });
  });

  it.each([1, 2, null])('rejects missing receipts at version %s', async (version) => {
    const { env, user, entry } = await correctedEntry();
    await env.DB.prepare(
      'DELETE FROM expense_mutations WHERE owner_id = ? AND expense_id = ? AND (? IS NULL OR version = ?)',
    )
      .bind(user.userId, entry.id, version, version)
      .run();
    expect(await verifyAuditChain(env.DB, user.userId)).toMatchObject({
      valid: false,
      expenseId: entry.id,
    });
  });

  it('never reports an unhashed history as verified', async () => {
    const { env, user, entry } = await correctedEntry();
    await env.DB.prepare(
      'UPDATE expense_mutations SET entry_hash = NULL, prev_hash = NULL WHERE owner_id = ?',
    )
      .bind(user.userId)
      .run();
    expect(await verifyAuditChain(env.DB, user.userId)).toMatchObject({
      valid: false,
      expenseId: entry.id,
    });
  });

  it('compares the latest receipt with the stored entry', async () => {
    const { env, user, entry } = await correctedEntry();
    await env.DB.prepare('UPDATE expenses SET amount_minor = 999 WHERE owner_id = ? AND id = ?')
      .bind(user.userId, entry.id)
      .run();
    expect(await verifyAuditChain(env.DB, user.userId)).toMatchObject({
      valid: false,
      expenseId: entry.id,
    });
  });

  it('verifies only the requested owner, including an empty ledger', async () => {
    const { env, user, entry } = await correctedEntry();
    const other = await principal(env);
    await env.DB.prepare('DELETE FROM expense_mutations WHERE owner_id = ? AND expense_id = ?')
      .bind(user.userId, entry.id)
      .run();
    expect(await verifyAuditChain(env.DB, other.userId)).toEqual({ valid: true, checked: 0 });
    expect(await verifyAuditChain(env.DB, user.userId)).toMatchObject({ valid: false });
  });
});

function countingDb(db: D1Database) {
  let roundTrips = 0;
  let statements = 0;
  let writes = 0;
  const wrapStatement = (stmt: D1PreparedStatement, sql: string): D1PreparedStatement =>
    new Proxy(stmt, {
      get(target, prop, receiver) {
        if (prop === 'bind') {
          return (...values: unknown[]) => wrapStatement(target.bind(...values), sql);
        }
        if (prop === 'run' || prop === 'all' || prop === 'first' || prop === 'raw') {
          const fn = Reflect.get(target, prop, target);
          if (typeof fn === 'function') {
            return (...args: unknown[]) => {
              roundTrips += 1;
              statements += 1;
              if (/^\s*(insert|update|delete)\b/i.test(sql)) writes += 1;
              return Reflect.apply(fn, target, args);
            };
          }
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
  const proxy = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === 'prepare') {
        return (query: string) => wrapStatement(target.prepare(query), query);
      }
      if (prop === 'batch') {
        return <T = unknown>(batch: D1PreparedStatement[]) => {
          roundTrips += 1;
          statements += batch.length;
          return target.batch<T>(batch);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return {
    db: proxy,
    reset() {
      roundTrips = 0;
      statements = 0;
      writes = 0;
    },
    counts: () => ({ roundTrips, statements, writes }),
  };
}

describe('batched D1 pre-flight reads and audit continuity', () => {
  it('bounds ledger mutations to two D1 round-trips and preserves full audit chains', async () => {
    const env = bindings();
    const user = await principal(env);
    const metered = countingDb(env.DB);
    const store = ledgerStore(metered.db);
    await createCategory(store, user.userId, {
      name: 'Insurance',
      description: 'Synthetic policies',
      idempotencyKey: crypto.randomUUID(),
    });

    metered.reset();
    const created = await createExpense(
      store,
      user.userId,
      createExpenseSchema.parse(expenseInput({ category: 'insurance' })),
    );
    expect(metered.counts().roundTrips).toBe(2);

    metered.reset();
    const updated = await updateExpense(store, user.userId, {
      expenseId: created.id,
      expectedVersion: 1,
      match: { description: created.description },
      changes: { amount: '460.00', category: 'transport' },
      idempotencyKey: crypto.randomUUID(),
    });
    expect(metered.counts().roundTrips).toBe(2);

    metered.reset();
    await reclassifyEntries(store, user.userId, {
      entries: [{ entryId: updated.id, expectedVersion: updated.version }],
      category: 'insurance',
      idempotencyKey: crypto.randomUUID(),
    });
    expect(metered.counts().roundTrips).toBe(2);

    metered.reset();
    const deleted = await deleteExpense(store, user.userId, {
      expenseId: updated.id,
      expectedVersion: 3,
      match: { description: updated.description },
      idempotencyKey: crypto.randomUUID(),
    });
    expect(metered.counts().roundTrips).toBe(2);

    await restoreEntry(store, user.userId, {
      entryId: deleted.id,
      expectedVersion: deleted.version,
      match: { description: deleted.description },
      idempotencyKey: crypto.randomUUID(),
    });
    expect(await verifyAuditChain(env.DB, user.userId)).toEqual({ valid: true, checked: 5 });

    metered.reset();
    const returningId = await identityOwner(metered.db, {
      provider: 'google',
      subject: user.subject,
    });
    expect(returningId).toBe(user.userId);
    expect(metered.counts()).toEqual({ roundTrips: 1, statements: 1, writes: 0 });
  });

  it('scopes omitted match.type to the target entry type inside batched pre-flight reads', async () => {
    const env = bindings();
    const user = await principal(env);
    const store = ledgerStore(env.DB);
    const expense = await createExpense(
      store,
      user.userId,
      createExpenseSchema.parse(expenseInput({ description: 'Bono', type: 'expense' })),
    );
    await createExpense(
      store,
      user.userId,
      createExpenseSchema.parse(expenseInput({ description: 'Bono', type: 'income' })),
    );
    const updated = await updateExpense(store, user.userId, {
      expenseId: expense.id,
      expectedVersion: 1,
      match: { description: 'Bono' },
      changes: { amount: '475.00' },
      idempotencyKey: crypto.randomUUID(),
    });
    expect(updated.version).toBe(2);
    expect(await verifyAuditChain(env.DB, user.userId)).toEqual({ valid: true, checked: 3 });

    await createExpense(
      store,
      user.userId,
      createExpenseSchema.parse(
        expenseInput({
          description: 'Bono',
          type: 'expense',
          duplicateConfirmation: [{ id: updated.id, version: updated.version }],
        }),
      ),
    );
    await expect(
      updateExpense(store, user.userId, {
        expenseId: updated.id,
        expectedVersion: 2,
        match: { description: 'Bono' },
        changes: { amount: '480.00' },
        idempotencyKey: crypto.randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'AMBIGUOUS_TARGET' });
  });

  it('normalizes short and non-Spanish Unicode accents consistently in search and duplicate checks', async () => {
    const env = bindings();
    const user = await principal(env);
    const store = ledgerStore(env.DB);
    const tea = await createExpense(
      store,
      user.userId,
      createExpenseSchema.parse(expenseInput({ description: 'Té', amount: '45.00' })),
    );
    await expect(
      createExpense(
        store,
        user.userId,
        createExpenseSchema.parse(expenseInput({ description: 'Te', amount: '45.00' })),
      ),
    ).rejects.toMatchObject({ code: 'POSSIBLE_DUPLICATE' });
    const creme = await createExpense(
      store,
      user.userId,
      createExpenseSchema.parse(expenseInput({ description: 'Crème brûlée', amount: '120.00' })),
    );
    expect((await listExpenses(store, user.userId, { query: 'creme brulee' })).expenses).toEqual([
      creme,
    ]);
    expect((await listExpenses(store, user.userId, { query: 'te' })).expenses).toEqual([tea]);
  });
});
