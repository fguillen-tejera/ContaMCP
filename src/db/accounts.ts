import { and, eq, isNull, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import {
  customCategorySchema,
  isDefaultCategory,
  MAX_ACTIVE_CUSTOM_CATEGORIES,
} from '../domain/category';
import { formatMinor, toMinor } from '../domain/expense';
import { budgetSchema, monthEnd, preferencesSchema } from '../domain/insights';
import type { AccountStore } from '../planning/account-store';
import {
  accountMutations,
  expenses,
  monthlyBudgets,
  recurringEntries,
  userCategories,
  userPreferences,
} from './schema';

function asBudget(row: typeof monthlyBudgets.$inferSelect) {
  const { ownerId: _owner, amountMinor, ...rest } = row;
  return budgetSchema.parse({ ...rest, limitAmount: formatMinor(BigInt(amountMinor)) });
}

function asCategory(row: typeof userCategories.$inferSelect) {
  const { ownerId: _owner, ...rest } = row;
  return customCategorySchema.parse(rest);
}

export function accountStore(binding: D1Database): AccountStore {
  const db = drizzle(binding);
  return {
    async findBudget(ownerId, key) {
      const row = await db
        .select()
        .from(monthlyBudgets)
        .where(
          and(
            eq(monthlyBudgets.ownerId, ownerId),
            eq(monthlyBudgets.month, key.month),
            eq(monthlyBudgets.category, key.category),
            eq(monthlyBudgets.currency, key.currency),
          ),
        )
        .get();
      return row ? asBudget(row) : undefined;
    },
    async findPreferences(ownerId) {
      const row = await db
        .select()
        .from(userPreferences)
        .where(eq(userPreferences.ownerId, ownerId))
        .get();
      if (!row) return;
      const { ownerId: _owner, ...rest } = row;
      return preferencesSchema.parse(rest);
    },
    async findCategory(ownerId, id) {
      const row = await db
        .select()
        .from(userCategories)
        .where(and(eq(userCategories.ownerId, ownerId), eq(userCategories.id, id)))
        .get();
      return row ? asCategory(row) : undefined;
    },
    async findCategoryByKey(ownerId, key) {
      const row = await db
        .select()
        .from(userCategories)
        .where(and(eq(userCategories.ownerId, ownerId), eq(userCategories.key, key)))
        .get();
      return row ? asCategory(row) : undefined;
    },
    async listCategories(ownerId, includeArchived) {
      const rows = await db
        .select()
        .from(userCategories)
        .where(
          and(
            eq(userCategories.ownerId, ownerId),
            includeArchived ? undefined : eq(userCategories.active, true),
          ),
        )
        .orderBy(userCategories.key);
      return rows.map(asCategory);
    },
    async findActiveRecurringByCategory(ownerId, categoryKey) {
      const rows = await db
        .select({ data: recurringEntries.data })
        .from(recurringEntries)
        .where(
          and(
            eq(recurringEntries.ownerId, ownerId),
            sql`json_extract(${recurringEntries.data}, '$.active') = 1`,
            sql`json_extract(${recurringEntries.data}, '$.category') = ${categoryKey}`,
          ),
        )
        .orderBy(sql`json_extract(${recurringEntries.data}, '$.nextDate')`, recurringEntries.id)
        .limit(20);
      return rows.map((row) => ({
        id: row.data.id,
        description: row.data.description,
        nextDate: row.data.nextDate,
      }));
    },
    async findAccountMutation(ownerId, key) {
      return db
        .select({
          hash: accountMutations.hash,
          kind: accountMutations.kind,
          after: accountMutations.after,
        })
        .from(accountMutations)
        .where(and(eq(accountMutations.ownerId, ownerId), eq(accountMutations.key, key)))
        .get();
    },
    async commitAccount(mutation) {
      const { ownerId, before, after } = mutation;
      if (mutation.kind === 'budget') {
        const versionGuard = before
          ? sql`EXISTS(SELECT 1 FROM ${monthlyBudgets} WHERE ${monthlyBudgets.ownerId} = ${ownerId} AND ${monthlyBudgets.id} = ${after.id} AND ${monthlyBudgets.version} = ${before.version})`
          : sql`1`;
        const categoryGuard =
          mutation.after.active && !isDefaultCategory(mutation.after.category)
            ? sql`EXISTS(SELECT 1 FROM ${userCategories} WHERE ${userCategories.ownerId} = ${ownerId} AND ${userCategories.key} = ${mutation.after.category} AND ${userCategories.active} = 1)`
            : sql`1`;
        const receipt = db.insert(accountMutations).values({
          ownerId,
          key: mutation.key,
          hash: mutation.hash,
          kind: mutation.kind,
          entityId: after.id,
          version: sql`CASE WHEN ${versionGuard} AND ${categoryGuard} THEN ${after.version} ELSE NULL END`,
          before,
          after,
          createdAt: after.updatedAt,
        });
        const { limitAmount, ...budget } = mutation.after;
        const values = { ...budget, ownerId, amountMinor: toMinor(limitAmount) };
        await db.batch([
          receipt,
          before
            ? db
                .update(monthlyBudgets)
                .set(values)
                .where(
                  and(
                    eq(monthlyBudgets.ownerId, ownerId),
                    eq(monthlyBudgets.id, after.id),
                    eq(monthlyBudgets.version, before.version),
                  ),
                )
            : db.insert(monthlyBudgets).values(values),
        ]);
        return;
      }
      if (mutation.kind === 'category') {
        const versionGuard = before
          ? sql`EXISTS(SELECT 1 FROM ${userCategories} WHERE ${userCategories.ownerId} = ${ownerId} AND ${userCategories.id} = ${after.id} AND ${userCategories.version} = ${before.version})`
          : sql`1`;
        const capGuard =
          mutation.after.active && !mutation.before?.active
            ? sql`(SELECT COUNT(*) FROM ${userCategories} WHERE ${userCategories.ownerId} = ${ownerId} AND ${userCategories.active} = 1) < ${MAX_ACTIVE_CUSTOM_CATEGORIES}`
            : sql`1`;
        const archiveGuard =
          mutation.before?.active && !mutation.after.active
            ? sql`NOT EXISTS(SELECT 1 FROM ${recurringEntries} WHERE ${recurringEntries.ownerId} = ${ownerId} AND json_extract(${recurringEntries.data}, '$.active') = 1 AND json_extract(${recurringEntries.data}, '$.category') = ${mutation.after.key})`
            : sql`1`;
        const receipt = db.insert(accountMutations).values({
          ownerId,
          key: mutation.key,
          hash: mutation.hash,
          kind: mutation.kind,
          entityId: after.id,
          version: sql`CASE WHEN ${versionGuard} AND ${capGuard} AND ${archiveGuard} THEN ${after.version} ELSE NULL END`,
          before,
          after,
          createdAt: after.updatedAt,
        });
        const values = { ...mutation.after, ownerId };
        await db.batch([
          receipt,
          before
            ? db
                .update(userCategories)
                .set(values)
                .where(
                  and(
                    eq(userCategories.ownerId, ownerId),
                    eq(userCategories.id, after.id),
                    eq(userCategories.version, before.version),
                  ),
                )
            : db.insert(userCategories).values(values),
        ]);
        return;
      }
      const receipt = db.insert(accountMutations).values({
        ownerId,
        key: mutation.key,
        hash: mutation.hash,
        kind: mutation.kind,
        entityId: after.id,
        version: before
          ? sql`CASE WHEN EXISTS(SELECT 1 FROM ${userPreferences} WHERE ${userPreferences.ownerId} = ${ownerId} AND ${userPreferences.id} = ${after.id} AND ${userPreferences.version} = ${before.version}) THEN ${after.version} ELSE NULL END`
          : after.version,
        before,
        after,
        createdAt: after.updatedAt,
      });
      const values = { ...mutation.after, ownerId };
      await db.batch([
        receipt,
        before
          ? db
              .update(userPreferences)
              .set(values)
              .where(
                and(
                  eq(userPreferences.ownerId, ownerId),
                  eq(userPreferences.id, after.id),
                  eq(userPreferences.version, before.version),
                ),
              )
          : db.insert(userPreferences).values(values),
      ]);
    },
    async listBudgets(ownerId, month, includeInactive) {
      const rows = await db
        .select({
          budget: monthlyBudgets,
          spentMinor: sql<string>`CAST(COALESCE(SUM(${expenses.amountMinor}), 0) AS TEXT)`,
          unverifiedMinor: sql<string>`CAST(COALESCE(SUM(CASE WHEN ${expenses.paymentStatus} = 'unverified' THEN ${expenses.amountMinor} ELSE 0 END), 0) AS TEXT)`,
          count: sql<number>`COUNT(${expenses.id})`,
        })
        .from(monthlyBudgets)
        .leftJoin(
          expenses,
          and(
            eq(expenses.ownerId, ownerId),
            eq(expenses.category, monthlyBudgets.category),
            eq(expenses.currency, monthlyBudgets.currency),
            eq(expenses.type, 'expense'),
            isNull(expenses.deletedAt),
            sql`${expenses.date} >= ${`${month}-01`} AND ${expenses.date} <= ${monthEnd(month)}`,
          ),
        )
        .where(
          and(
            eq(monthlyBudgets.ownerId, ownerId),
            eq(monthlyBudgets.month, month),
            includeInactive ? undefined : eq(monthlyBudgets.active, true),
          ),
        )
        .groupBy(monthlyBudgets.id)
        .orderBy(monthlyBudgets.category, monthlyBudgets.currency);
      return rows.map((row) => ({ ...row, budget: asBudget(row.budget) }));
    },
  };
}
