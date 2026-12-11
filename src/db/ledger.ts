import { and, desc, eq, gte, inArray, isNull, isNotNull, lte, or, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { customCategorySchema, isDefaultCategory } from '../domain/category';
import {
  type CorrectionMatch,
  type Expense,
  expenseSchema,
  formatMinor,
  toMinor,
} from '../domain/expense';
import type { LedgerStore } from '../expenses/service';
import {
  accountMutations,
  expenses,
  mutations,
  recurringEntries,
  planningMutations,
  userCategories,
} from './schema';
import { planningStore } from './planning';
import { accountStore } from './accounts';
import { queryStore } from './queries';
import { filterConditions } from './filters';
import {
  duplicateTokens,
  normalizeSearchText,
  type DuplicateProbe,
  type DuplicateAcknowledgement,
} from '../expenses/duplicates';

function asExpense(row: typeof expenses.$inferSelect): Expense {
  const { ownerId: _ownerId, descriptionNorm: _descriptionNorm, amountMinor, ...rest } = row;
  return { ...rest, amountMinor: amountMinor.toString(), amount: formatMinor(BigInt(amountMinor)) };
}

function asCategory(row: typeof userCategories.$inferSelect) {
  const { ownerId: _owner, ...rest } = row;
  return customCategorySchema.parse(rest);
}

function correctionConditions(
  ownerId: string,
  match: CorrectionMatch,
  deleted = false,
  targetIdForType?: string,
) {
  return and(
    eq(expenses.ownerId, ownerId),
    match.type
      ? eq(expenses.type, match.type)
      : targetIdForType
        ? sql`${expenses.type} = (SELECT target.type FROM ${expenses} AS target WHERE target.owner_id = ${ownerId} AND target.id = ${targetIdForType})`
        : undefined,
    deleted ? isNotNull(expenses.deletedAt) : isNull(expenses.deletedAt),
    match.description === undefined ? undefined : eq(expenses.description, match.description),
    match.date === undefined ? undefined : eq(expenses.date, match.date),
    match.category === undefined ? undefined : eq(expenses.category, match.category),
    match.currency === undefined ? undefined : eq(expenses.currency, match.currency),
    match.currentAmount === undefined
      ? undefined
      : eq(expenses.amountMinor, toMinor(match.currentAmount)),
  );
}

function duplicateConditions(
  ownerId: string,
  probe: DuplicateProbe,
  acknowledged: DuplicateAcknowledgement[] = [],
  excludeId?: string,
) {
  const minor = BigInt(probe.amountMinor);
  const tolerance = minor / 20n > 0n ? minor / 20n : 1n;
  const tokens = duplicateTokens(probe.description);
  const overlap = tokens.length
    ? sql.join(
        tokens.map(
          (token) =>
            sql`CASE WHEN instr(${expenses.descriptionNorm}, ${token}) > 0 THEN 1 ELSE 0 END`,
        ),
        sql` + `,
      )
    : sql`0`;
  return and(
    eq(expenses.ownerId, ownerId),
    isNull(expenses.deletedAt),
    eq(expenses.type, probe.type),
    eq(expenses.currency, probe.currency),
    sql`${expenses.date} BETWEEN date(${probe.date}, '-3 days') AND date(${probe.date}, '+3 days')`,
    or(
      and(
        gte(expenses.amountMinor, Number(minor - tolerance)),
        lte(expenses.amountMinor, Number(minor + tolerance)),
      ),
      and(eq(expenses.source, 'recurring'), eq(expenses.paymentStatus, 'unverified')),
    ),
    tokens.length
      ? sql`(${overlap}) >= ${Math.ceil(tokens.length / 2)}`
      : sql`trim(${expenses.descriptionNorm}) = ${normalizeSearchText(probe.description.trim())}`,
    excludeId ? sql`${expenses.id} != ${excludeId}` : undefined,
    ...acknowledged.map(
      (item) => sql`NOT (${expenses.id} = ${item.id} AND ${expenses.version} = ${item.version})`,
    ),
  );
}

function canonicalize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalize(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function receiptEntryHash(receipt: {
  expenseId: string;
  version: number;
  key: string;
  hash: string;
  before: Expense | null;
  after: Expense;
  createdAt: string;
  prevHash: string | null;
}): Promise<string> {
  return sha256Hex(
    canonicalize({
      expenseId: receipt.expenseId,
      version: receipt.version,
      key: receipt.key,
      requestHash: receipt.hash,
      before: receipt.before,
      after: receipt.after,
      createdAt: receipt.createdAt,
      prevHash: receipt.prevHash,
    }),
  );
}

export type AuditChainResult =
  | { valid: true; checked: number }
  | { valid: false; expenseId: string; version: number };

// Missing hashes, including legacy receipts, cannot establish integrity. Compare
// receipts and current entries from one snapshot so concurrent writes cannot look like truncation.
export async function verifyAuditChain(
  binding: D1Database,
  ownerId: string,
): Promise<AuditChainResult> {
  const db = drizzle(binding);
  const [rows, receipts] = await db.batch([
    db.select().from(expenses).where(eq(expenses.ownerId, ownerId)),
    db
      .select()
      .from(mutations)
      .where(eq(mutations.ownerId, ownerId))
      .orderBy(mutations.expenseId, mutations.version),
  ]);
  const current = new Map(rows.map((row) => [row.id, asExpense(row)]));
  const latest = new Map<string, Expense>();
  let previous: (typeof receipts)[number] | undefined;
  let checked = 0;
  for (const receipt of receipts) {
    const prior = latest.get(receipt.expenseId);
    const after = expenseSchema.safeParse(receipt.after);
    const before = receipt.before === null ? null : expenseSchema.safeParse(receipt.before);
    const linked = previous?.expenseId === receipt.expenseId ? previous.entryHash : null;
    if (
      !current.has(receipt.expenseId) ||
      receipt.entryHash === null ||
      receipt.version !== (prior?.version ?? 0) + 1 ||
      receipt.prevHash !== linked ||
      !after.success ||
      after.data.id !== receipt.expenseId ||
      after.data.version !== receipt.version ||
      after.data.updatedAt !== receipt.createdAt ||
      (prior
        ? !before?.success || canonicalize(before.data) !== canonicalize(prior)
        : before !== null)
    )
      return { valid: false, expenseId: receipt.expenseId, version: receipt.version };
    if ((await receiptEntryHash(receipt)) !== receipt.entryHash)
      return { valid: false, expenseId: receipt.expenseId, version: receipt.version };
    latest.set(receipt.expenseId, after.data);
    checked += 1;
    previous = receipt;
  }
  for (const [id, entry] of current) {
    if (canonicalize(latest.get(id)) !== canonicalize(entry))
      return { valid: false, expenseId: id, version: entry.version };
  }
  return { valid: true, checked };
}

export function ledgerStore(binding: D1Database): LedgerStore {
  const db = drizzle(binding);
  return {
    ...planningStore(db),
    ...accountStore(db),
    ...queryStore(db),
    async findDuplicates(ownerId, probe) {
      const rows = await db
        .select()
        .from(expenses)
        .where(duplicateConditions(ownerId, probe))
        .orderBy(expenses.date, expenses.id)
        .limit(21);
      return rows.map(asExpense);
    },
    async findMutation(ownerId, key) {
      const receipt = await db
        .select({ hash: mutations.hash, after: mutations.after })
        .from(mutations)
        .where(and(eq(mutations.ownerId, ownerId), eq(mutations.key, key)))
        .get();
      return receipt
        ? { hash: receipt.hash, after: expenseSchema.parse(receipt.after) }
        : undefined;
    },
    async findOccurrence(ownerId, recurringId, occurrenceDate) {
      const row = await db
        .select()
        .from(expenses)
        .where(
          and(
            eq(expenses.ownerId, ownerId),
            eq(expenses.recurringId, recurringId),
            eq(expenses.occurrenceDate, occurrenceDate),
          ),
        )
        .get();
      return row ? asExpense(row) : undefined;
    },
    async findExpense(ownerId, id) {
      const row = await db
        .select()
        .from(expenses)
        .where(and(eq(expenses.ownerId, ownerId), eq(expenses.id, id)))
        .get();
      return row ? asExpense(row) : undefined;
    },
    async findExpensesByIds(ownerId, ids) {
      if (ids.length === 0) return [];
      const rows = await db
        .select()
        .from(expenses)
        .where(and(eq(expenses.ownerId, ownerId), inArray(expenses.id, ids)));
      return rows.map(asExpense);
    },
    async findCorrectionMatches(ownerId, match, deleted) {
      const rows = await db
        .select()
        .from(expenses)
        .where(correctionConditions(ownerId, match, deleted))
        .limit(2);
      return rows.map(asExpense);
    },
    async prepareCreate(ownerId, { key, category, probe }) {
      const mutationQuery = db
        .select({ hash: mutations.hash, after: mutations.after })
        .from(mutations)
        .where(and(eq(mutations.ownerId, ownerId), eq(mutations.key, key)))
        .limit(1);
      const duplicateQuery = db
        .select()
        .from(expenses)
        .where(duplicateConditions(ownerId, probe))
        .orderBy(expenses.date, expenses.id)
        .limit(21);
      if (isDefaultCategory(category)) {
        const [receiptRows, duplicateRows] = await db.batch([mutationQuery, duplicateQuery]);
        const receipt = receiptRows[0];
        return {
          prior: receipt
            ? { hash: receipt.hash, after: expenseSchema.parse(receipt.after) }
            : undefined,
          category: undefined,
          duplicates: duplicateRows.map(asExpense),
        };
      }
      const categoryQuery = db
        .select()
        .from(userCategories)
        .where(and(eq(userCategories.ownerId, ownerId), eq(userCategories.key, category)))
        .limit(1);
      const [receiptRows, duplicateRows, categoryRows] = await db.batch([
        mutationQuery,
        duplicateQuery,
        categoryQuery,
      ]);
      const receipt = receiptRows[0];
      return {
        prior: receipt
          ? { hash: receipt.hash, after: expenseSchema.parse(receipt.after) }
          : undefined,
        category: categoryRows[0] ? asCategory(categoryRows[0]) : undefined,
        duplicates: duplicateRows.map(asExpense),
      };
    },
    async prepareCorrection(
      ownerId,
      { key, expenseId, expectedVersion, match, deleted, category },
    ) {
      const mutationQuery = db
        .select({ hash: mutations.hash, after: mutations.after })
        .from(mutations)
        .where(and(eq(mutations.ownerId, ownerId), eq(mutations.key, key)))
        .limit(1);
      const expenseQuery = db
        .select()
        .from(expenses)
        .where(and(eq(expenses.ownerId, ownerId), eq(expenses.id, expenseId)))
        .limit(1);
      const matchQuery = db
        .select()
        .from(expenses)
        .where(correctionConditions(ownerId, match, deleted, expenseId))
        .limit(2);
      const prevHashQuery = db
        .select({ entryHash: mutations.entryHash })
        .from(mutations)
        .where(
          and(
            eq(mutations.ownerId, ownerId),
            eq(mutations.expenseId, expenseId),
            eq(mutations.version, expectedVersion),
          ),
        )
        .limit(1);
      if (category === undefined || isDefaultCategory(category)) {
        const [receiptRows, expenseRows, matchRows, prevRows] = await db.batch([
          mutationQuery,
          expenseQuery,
          matchQuery,
          prevHashQuery,
        ]);
        const receipt = receiptRows[0];
        return {
          prior: receipt
            ? { hash: receipt.hash, after: expenseSchema.parse(receipt.after) }
            : undefined,
          expense: expenseRows[0] ? asExpense(expenseRows[0]) : undefined,
          matches: matchRows.map(asExpense),
          prevHash: prevRows[0]?.entryHash ?? null,
          category: undefined,
        };
      }
      const categoryQuery = db
        .select()
        .from(userCategories)
        .where(and(eq(userCategories.ownerId, ownerId), eq(userCategories.key, category)))
        .limit(1);
      const [receiptRows, expenseRows, matchRows, prevRows, categoryRows] = await db.batch([
        mutationQuery,
        expenseQuery,
        matchQuery,
        prevHashQuery,
        categoryQuery,
      ]);
      const receipt = receiptRows[0];
      return {
        prior: receipt
          ? { hash: receipt.hash, after: expenseSchema.parse(receipt.after) }
          : undefined,
        expense: expenseRows[0] ? asExpense(expenseRows[0]) : undefined,
        matches: matchRows.map(asExpense),
        prevHash: prevRows[0]?.entryHash ?? null,
        category: categoryRows[0] ? asCategory(categoryRows[0]) : undefined,
      };
    },
    async prepareReclassification(ownerId, { key, category, entries }) {
      const ids = entries.map((item) => item.entryId);
      const receiptQuery = db
        .select({
          hash: accountMutations.hash,
          kind: accountMutations.kind,
          after: accountMutations.after,
        })
        .from(accountMutations)
        .where(and(eq(accountMutations.ownerId, ownerId), eq(accountMutations.key, key)))
        .limit(1);
      const expenseQuery = db
        .select()
        .from(expenses)
        .where(and(eq(expenses.ownerId, ownerId), inArray(expenses.id, ids)));
      const prevHashQuery = db
        .select({
          expenseId: mutations.expenseId,
          version: mutations.version,
          entryHash: mutations.entryHash,
        })
        .from(mutations)
        .where(
          and(
            eq(mutations.ownerId, ownerId),
            or(
              ...entries.map((item) =>
                and(
                  eq(mutations.expenseId, item.entryId),
                  eq(mutations.version, item.expectedVersion),
                ),
              ),
            ),
          ),
        );
      if (isDefaultCategory(category)) {
        const [receiptRows, expenseRows, prevRows] = await db.batch([
          receiptQuery,
          expenseQuery,
          prevHashQuery,
        ]);
        const prevHashes = new Map<string, string | null>();
        for (const row of prevRows)
          prevHashes.set(`${row.expenseId}:${row.version}`, row.entryHash ?? null);
        return {
          prior: receiptRows[0],
          expenses: expenseRows.map(asExpense),
          prevHashes,
          category: undefined,
        };
      }
      const categoryQuery = db
        .select()
        .from(userCategories)
        .where(and(eq(userCategories.ownerId, ownerId), eq(userCategories.key, category)))
        .limit(1);
      const [receiptRows, expenseRows, prevRows, categoryRows] = await db.batch([
        receiptQuery,
        expenseQuery,
        prevHashQuery,
        categoryQuery,
      ]);
      const prevHashes = new Map<string, string | null>();
      for (const row of prevRows)
        prevHashes.set(`${row.expenseId}:${row.version}`, row.entryHash ?? null);
      return {
        prior: receiptRows[0],
        expenses: expenseRows.map(asExpense),
        prevHashes,
        category: categoryRows[0] ? asCategory(categoryRows[0]) : undefined,
      };
    },
    async commit(mutation) {
      const { after, before, ownerId } = mutation;
      // The previous receipt of this expense is already committed and immutable,
      // so reading it outside the batch is race-free; the (expense, version) unique
      // index still serializes concurrent writers of the same version.
      const prevHash =
        mutation.prevHash !== undefined
          ? mutation.prevHash
          : before
            ? ((
                await db
                  .select({ entryHash: mutations.entryHash })
                  .from(mutations)
                  .where(
                    and(
                      eq(mutations.ownerId, ownerId),
                      eq(mutations.expenseId, after.id),
                      eq(mutations.version, before.version),
                    ),
                  )
                  .get()
              )?.entryHash ?? null)
            : null;
      const entryHash = await receiptEntryHash({
        expenseId: after.id,
        version: after.version,
        key: mutation.key,
        hash: mutation.hash,
        before,
        after,
        createdAt: after.updatedAt,
        prevHash,
      });
      const values = {
        id: after.id,
        ownerId,
        source: after.source,
        paymentStatus: after.paymentStatus,
        type: after.type,
        recurringId: after.recurringId,
        occurrenceDate: after.occurrenceDate,
        description: after.description,
        descriptionNorm: normalizeSearchText(after.description),
        amountMinor: toMinor(after.amount),
        currency: after.currency,
        date: after.date,
        category: after.category,
        version: after.version,
        deletedAt: after.deletedAt,
        createdAt: after.createdAt,
        updatedAt: after.updatedAt,
      };
      const schedule = mutation.schedule;
      const needsActiveCategory =
        (!before || (!mutation.restore && before.category !== after.category)) &&
        !isDefaultCategory(after.category);
      const categoryGuard = needsActiveCategory
        ? sql`EXISTS(SELECT 1 FROM ${userCategories} WHERE ${userCategories.ownerId} = ${ownerId} AND ${userCategories.key} = ${after.category} AND ${userCategories.active} = 1)`
        : sql`1`;
      const scheduleGuard = schedule
        ? sql`EXISTS(SELECT 1 FROM ${recurringEntries} WHERE ${recurringEntries.ownerId} = ${ownerId} AND ${recurringEntries.id} = ${schedule.before.id} AND ${recurringEntries.version} = ${schedule.before.version} AND json_extract(${recurringEntries.data}, '$.active') = 1 AND json_extract(${recurringEntries.data}, '$.nextDate') = ${schedule.before.nextDate} AND ${after.paymentStatus === 'unverified' ? sql`json_extract(${recurringEntries.data}, '$.automatic') = 1` : sql`1`})`
        : sql`1`;
      const scheduleWrites = schedule
        ? [
            db.insert(planningMutations).values({
              ownerId,
              key: `occurrence_${after.id}_${after.version}`,
              hash: mutation.hash,
              kind: 'recurring',
              entityId: schedule.after.id,
              version: schedule.after.version,
              before: schedule.before,
              after: schedule.after,
              details: {
                operation: after.paymentStatus === 'unverified' ? 'automatic_recording' : 'confirm',
                entryId: after.id,
                occurrenceDate: after.occurrenceDate,
                paidDate: after.date,
              },
              createdAt: after.updatedAt,
            }),
            db
              .update(recurringEntries)
              .set({ data: schedule.after, version: schedule.after.version })
              .where(
                and(
                  eq(recurringEntries.ownerId, ownerId),
                  eq(recurringEntries.id, schedule.before.id),
                  eq(recurringEntries.version, schedule.before.version),
                ),
              ),
          ]
        : [];
      const receipt = db.insert(mutations).values({
        ownerId,
        key: mutation.key,
        hash: mutation.hash,
        expenseId: after.id,
        // A failed correction precondition must abort the whole batch, including its receipt.
        // Checking in the receipt statement also closes the candidate-query/commit race.
        version: mutation.before
          ? sql`CASE WHEN
              (SELECT COUNT(*) = 1 AND MAX(CASE WHEN id = ${after.id} AND version = ${mutation.before.version} THEN 1 ELSE 0 END) = 1
                FROM (SELECT ${expenses.id} AS id, ${expenses.version} AS version FROM ${expenses} WHERE ${correctionConditions(ownerId, mutation.match, mutation.restore)} LIMIT 2)) = 1
              AND ${categoryGuard}
              AND ${scheduleGuard}
              AND ${mutation.restore ? sql`NOT EXISTS(SELECT 1 FROM ${expenses} WHERE ${duplicateConditions(ownerId, after, mutation.duplicateConfirmation, after.id)})` : sql`1`}
              THEN ${after.version} ELSE NULL END`
          : sql`CASE WHEN NOT EXISTS(SELECT 1 FROM ${expenses} WHERE ${duplicateConditions(ownerId, after, mutation.duplicateConfirmation, after.id)})
            AND ${categoryGuard}
            AND ${scheduleGuard}
            THEN ${after.version} ELSE NULL END`,
        before,
        after,
        prevHash,
        entryHash,
        createdAt: after.updatedAt,
      });
      if (before) {
        // The unique (expense, version) audit entry serializes concurrent corrections.
        // D1 batch rolls back both statements if a retry key or version already exists.
        await db.batch([
          receipt,
          db
            .update(expenses)
            .set(values)
            .where(
              and(
                eq(expenses.ownerId, ownerId),
                eq(expenses.id, after.id),
                eq(expenses.version, before.version),
              ),
            ),
          ...scheduleWrites,
        ]);
      } else {
        await db.batch([db.insert(expenses).values(values), receipt, ...scheduleWrites]);
      }
    },
    async commitReclassification(batch) {
      const { ownerId, targetCategory, verifiedEntries, updates } = batch;
      let prevHashes: ReadonlyMap<string, string | null>;
      if (batch.prevHashes) {
        prevHashes = batch.prevHashes;
      } else {
        const fetched = new Map<string, string | null>();
        if (updates.length > 0) {
          const prevRows = await db
            .select({
              expenseId: mutations.expenseId,
              version: mutations.version,
              entryHash: mutations.entryHash,
            })
            .from(mutations)
            .where(
              and(
                eq(mutations.ownerId, ownerId),
                or(
                  ...updates.map((item) =>
                    and(
                      eq(mutations.expenseId, item.before.id),
                      eq(mutations.version, item.before.version),
                    ),
                  ),
                ),
              ),
            );
          for (const row of prevRows)
            fetched.set(`${row.expenseId}:${row.version}`, row.entryHash ?? null);
        }
        prevHashes = fetched;
      }
      const categoryGuard = isDefaultCategory(targetCategory)
        ? sql`1`
        : sql`EXISTS(SELECT 1 FROM ${userCategories} WHERE ${userCategories.ownerId} = ${ownerId} AND ${userCategories.key} = ${targetCategory} AND ${userCategories.active} = 1)`;
      const entryGuards = verifiedEntries.map(
        (entry) =>
          sql`EXISTS(SELECT 1 FROM ${expenses} WHERE ${expenses.ownerId} = ${ownerId} AND ${expenses.id} = ${entry.id} AND ${expenses.version} = ${entry.version} AND ${expenses.deletedAt} IS NULL)`,
      );
      const allEntriesGuard = entryGuards.length ? sql.join(entryGuards, sql` AND `) : sql`1`;
      const batchReceipt = db.insert(accountMutations).values({
        ownerId,
        key: batch.key,
        hash: batch.hash,
        kind: 'reclassification',
        entityId: batch.batchId,
        version: sql`CASE WHEN ${categoryGuard} AND ${allEntriesGuard} THEN 1 ELSE NULL END`,
        before: null,
        after: batch.result,
        createdAt: batch.recordedAt,
      });
      const hashedUpdates = await Promise.all(
        updates.map(async ({ before, after }) => {
          // Colon separator cannot appear in user idempotency keys, avoiding namespace collisions.
          const entryKey = `reclassify:${batch.key}:${after.id}`;
          const prevHash = prevHashes.get(`${before.id}:${before.version}`) ?? null;
          const entryHash = await receiptEntryHash({
            expenseId: after.id,
            version: after.version,
            key: entryKey,
            hash: batch.hash,
            before,
            after,
            createdAt: after.updatedAt,
            prevHash,
          });
          return { before, after, entryKey, prevHash, entryHash };
        }),
      );
      const entryStatements = hashedUpdates.flatMap(
        ({ before, after, entryKey, prevHash, entryHash }) => [
          db.insert(mutations).values({
            ownerId,
            key: entryKey,
            hash: batch.hash,
            expenseId: after.id,
            version: after.version,
            before,
            after,
            prevHash,
            entryHash,
            createdAt: after.updatedAt,
          }),
          db
            .update(expenses)
            .set({
              category: after.category,
              version: after.version,
              updatedAt: after.updatedAt,
            })
            .where(
              and(
                eq(expenses.ownerId, ownerId),
                eq(expenses.id, after.id),
                eq(expenses.version, before.version),
              ),
            ),
        ],
      );
      await db.batch([batchReceipt, ...entryStatements]);
    },
    async list(ownerId, filter, cursor) {
      const rows = await db
        .select()
        .from(expenses)
        .where(
          and(
            ...filterConditions(ownerId, filter, filter.deleted),
            cursor
              ? sql`(${expenses.date}, ${expenses.id}) < (${cursor.date}, ${cursor.id})`
              : undefined,
          ),
        )
        .orderBy(desc(expenses.date), desc(expenses.id))
        .limit(filter.limit + 1);
      return rows.map(asExpense);
    },
    async exportPage(ownerId, type, limit, cursor) {
      const rows = await db
        .select()
        .from(expenses)
        .where(
          and(
            eq(expenses.ownerId, ownerId),
            type ? eq(expenses.type, type) : undefined,
            cursor
              ? sql`(${expenses.createdAt}, ${expenses.id}) > (${cursor.createdAt}, ${cursor.id})`
              : undefined,
          ),
        )
        .orderBy(expenses.createdAt, expenses.id)
        .limit(limit + 1);
      return rows.map(asExpense);
    },
    async totals(ownerId, filter) {
      // SQLite SUM stays an integer; casting to text avoids JS Number precision loss.
      return db
        .select({
          type: expenses.type,
          currency: expenses.currency,
          minor: sql<string>`CAST(SUM(${expenses.amountMinor}) AS TEXT)`,
          count: sql<number>`COUNT(*)`,
          unverifiedCount: sql<number>`SUM(CASE WHEN ${expenses.paymentStatus} = 'unverified' THEN 1 ELSE 0 END)`,
        })
        .from(expenses)
        .where(and(...filterConditions(ownerId, filter)))
        .groupBy(expenses.currency, expenses.type)
        .orderBy(expenses.currency);
    },
  };
}
