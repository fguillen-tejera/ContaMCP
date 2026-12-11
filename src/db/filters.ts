import { eq, gte, isNull, isNotNull, lte, sql } from 'drizzle-orm';
import { toMinor, type Filter } from '../domain/expense';
import { normalizeSearchText } from '../expenses/duplicates';
import { expenses } from './schema';

export function filterConditions(
  ownerId: string,
  filter: Filter,
  deleted: 'exclude' | 'include' | 'only' = 'exclude',
) {
  return [
    eq(expenses.ownerId, ownerId),
    filter.type ? eq(expenses.type, filter.type) : undefined,
    filter.recurringId ? eq(expenses.recurringId, filter.recurringId) : undefined,
    filter.paymentStatus ? eq(expenses.paymentStatus, filter.paymentStatus) : undefined,
    deleted === 'exclude'
      ? isNull(expenses.deletedAt)
      : deleted === 'only'
        ? isNotNull(expenses.deletedAt)
        : undefined,
    filter.from ? gte(expenses.date, filter.from) : undefined,
    filter.to ? lte(expenses.date, filter.to) : undefined,
    filter.category ? eq(expenses.category, filter.category) : undefined,
    filter.currency ? eq(expenses.currency, filter.currency) : undefined,
    filter.minAmount ? gte(expenses.amountMinor, toMinor(filter.minAmount)) : undefined,
    filter.maxAmount ? lte(expenses.amountMinor, toMinor(filter.maxAmount)) : undefined,
    filter.query
      ? sql`instr(${expenses.descriptionNorm}, ${normalizeSearchText(filter.query)}) > 0`
      : undefined,
  ];
}
