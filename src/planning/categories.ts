import {
  type ArchiveCategory,
  type CreateCategory,
  type CustomCategory,
  type ListCategories,
  type UpdateCategory,
  DEFAULT_CATEGORIES,
  MAX_ACTIVE_CUSTOM_CATEGORIES,
  archiveCategorySchema,
  categoryKeySchema,
  createCategorySchema,
  customCategorySchema,
  isDefaultCategory,
  listCategoriesSchema,
  normalizeCategoryName,
  slugifyCategoryName,
  updateCategorySchema,
} from '../domain/category';
import { LedgerError } from '../domain/expense';
import { requestHash } from '../domain/mutation';
import type { AccountMutation, AccountStore } from './account-store';

export function assertActiveCategory(
  categoryKey: string,
  custom: CustomCategory | undefined,
): void {
  if (isDefaultCategory(categoryKey)) return;
  if (!custom)
    throw new LedgerError(
      'INVALID_INPUT',
      'Unknown category. Call list_categories to see available categories.',
    );
  if (!custom.active)
    throw new LedgerError(
      'CONFLICT',
      'Category is archived. Choose an active category or reactivate it first.',
    );
}

export async function requireActiveCategory(
  store: Pick<AccountStore, 'findCategoryByKey'>,
  ownerId: string,
  categoryKey: string,
): Promise<void> {
  if (isDefaultCategory(categoryKey)) return;
  assertActiveCategory(categoryKey, await store.findCategoryByKey(ownerId, categoryKey));
}

async function replay(store: AccountStore, ownerId: string, key: string, hash: string) {
  const prior = await store.findAccountMutation(ownerId, key);
  if (prior && (prior.hash !== hash || prior.kind !== 'category'))
    throw new LedgerError(
      'IDEMPOTENCY_CONFLICT',
      'Key already used for another account or category change.',
    );
  return prior;
}

function checkNameConflict(name: string, activeCustom: CustomCategory[], excludeId?: string): void {
  const normalized = normalizeCategoryName(name);
  if (DEFAULT_CATEGORIES.some((item) => normalizeCategoryName(item.name) === normalized))
    throw new LedgerError('CONFLICT', 'Category name conflicts with a built-in default category.');
  if (
    activeCustom.some(
      (item) => item.id !== excludeId && normalizeCategoryName(item.name) === normalized,
    )
  )
    throw new LedgerError('CONFLICT', 'An active custom category with this name already exists.');
}

async function commitCategory(
  store: AccountStore,
  mutation: Extract<AccountMutation, { kind: 'category' }>,
): Promise<CustomCategory> {
  try {
    await store.commitAccount(mutation);
    return mutation.after;
  } catch (error) {
    const prior = await replay(store, mutation.ownerId, mutation.key, mutation.hash);
    if (prior) return customCategorySchema.parse(prior.after);
    if (mutation.before) {
      const current = await store.findCategory(mutation.ownerId, mutation.before.id);
      if (current?.version !== mutation.before.version)
        throw new LedgerError('CONFLICT', 'Category changed. List categories again.');
      if (mutation.before.active && !mutation.after.active) {
        const blockingRecurring = await store.findActiveRecurringByCategory(
          mutation.ownerId,
          mutation.after.key,
        );
        if (blockingRecurring.length > 0)
          throw new LedgerError(
            'CONFLICT',
            'Cannot archive a category used by active recurring schedules. Update or pause those schedules first.',
            { blockingRecurring },
          );
      }
    } else {
      const existingByKey = await store.findCategoryByKey(mutation.ownerId, mutation.after.key);
      if (existingByKey)
        throw new LedgerError(
          'CONFLICT',
          existingByKey.active
            ? 'A custom category with this key already exists.'
            : 'An archived custom category with this key already exists. List archived categories and reactivate it with update_category instead.',
        );
    }
    if (mutation.after.active && !mutation.before?.active) {
      const active = await store.listCategories(mutation.ownerId, false);
      if (active.length >= MAX_ACTIVE_CUSTOM_CATEGORIES)
        throw new LedgerError(
          'CONFLICT',
          `At most ${MAX_ACTIVE_CUSTOM_CATEGORIES} active custom categories are allowed. Archive unused categories first.`,
        );
    }
    throw error;
  }
}

export async function listCategories(
  store: AccountStore,
  ownerId: string,
  raw: ListCategories = {},
) {
  const input = listCategoriesSchema.parse(raw);
  const custom = await store.listCategories(ownerId, input.includeArchived);
  return {
    defaults: DEFAULT_CATEGORIES.map((item) => ({ ...item })),
    custom,
  };
}

export async function createCategory(
  store: AccountStore,
  ownerId: string,
  raw: CreateCategory,
  now = new Date(),
): Promise<CustomCategory> {
  const input = createCategorySchema.parse(raw);
  const hash = await requestHash('createCategory', input);
  const prior = await replay(store, ownerId, input.idempotencyKey, hash);
  if (prior) return customCategorySchema.parse(prior.after);

  const rawKey = input.key ?? slugifyCategoryName(input.name);
  const parsedKey = categoryKeySchema.safeParse(rawKey);
  if (!parsedKey.success)
    throw new LedgerError(
      'INVALID_INPUT',
      'Could not derive a valid category key from name. Supply an explicit lowercase key (2-48 chars: a-z, 0-9, underscores).',
    );
  const key = parsedKey.data;
  if (isDefaultCategory(key))
    throw new LedgerError('CONFLICT', 'Category key conflicts with a built-in default category.');

  const existingByKey = await store.findCategoryByKey(ownerId, key);
  if (existingByKey)
    throw new LedgerError(
      'CONFLICT',
      existingByKey.active
        ? 'A custom category with this key already exists.'
        : 'An archived custom category with this key already exists. List archived categories and reactivate it with update_category instead.',
    );

  const active = await store.listCategories(ownerId, false);
  if (active.length >= MAX_ACTIVE_CUSTOM_CATEGORIES)
    throw new LedgerError(
      'CONFLICT',
      `At most ${MAX_ACTIVE_CUSTOM_CATEGORIES} active custom categories are allowed. Archive unused categories first.`,
    );
  checkNameConflict(input.name, active);

  const timestamp = now.toISOString();
  const after = customCategorySchema.parse({
    id: crypto.randomUUID(),
    key,
    name: input.name,
    description: input.description,
    active: true,
    version: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  return commitCategory(store, {
    kind: 'category',
    ownerId,
    key: input.idempotencyKey,
    hash,
    before: null,
    after,
  });
}

export async function updateCategory(
  store: AccountStore,
  ownerId: string,
  raw: UpdateCategory,
  now = new Date(),
): Promise<CustomCategory> {
  const input = updateCategorySchema.parse(raw);
  const hash = await requestHash('updateCategory', input);
  const prior = await replay(store, ownerId, input.idempotencyKey, hash);
  if (prior) return customCategorySchema.parse(prior.after);

  const before = await store.findCategory(ownerId, input.categoryId);
  if (!before) throw new LedgerError('NOT_FOUND', 'Category not found.');
  if (before.version !== input.expectedVersion)
    throw new LedgerError('CONFLICT', 'Category changed. List categories again.');

  const nextName = input.changes.name ?? before.name;
  const nextDescription =
    input.changes.description !== undefined ? input.changes.description : before.description;
  const nextActive = input.changes.active ?? before.active;

  if (before.active && !nextActive) {
    const blockingRecurring = await store.findActiveRecurringByCategory(ownerId, before.key);
    if (blockingRecurring.length > 0)
      throw new LedgerError(
        'CONFLICT',
        'Cannot archive a category used by active recurring schedules. Update or pause those schedules first.',
        { blockingRecurring },
      );
  }
  if (nextActive) {
    const active = await store.listCategories(ownerId, false);
    if (!before.active && active.length >= MAX_ACTIVE_CUSTOM_CATEGORIES)
      throw new LedgerError(
        'CONFLICT',
        `At most ${MAX_ACTIVE_CUSTOM_CATEGORIES} active custom categories are allowed. Archive unused categories first.`,
      );
    checkNameConflict(nextName, active, before.id);
  }

  const after = customCategorySchema.parse({
    ...before,
    name: nextName,
    description: nextDescription,
    active: nextActive,
    version: before.version + 1,
    updatedAt: now.toISOString(),
  });
  return commitCategory(store, {
    kind: 'category',
    ownerId,
    key: input.idempotencyKey,
    hash,
    before,
    after,
  });
}

export async function archiveCategory(
  store: AccountStore,
  ownerId: string,
  raw: ArchiveCategory,
  now = new Date(),
): Promise<CustomCategory> {
  const input = archiveCategorySchema.parse(raw);
  const hash = await requestHash('archiveCategory', input);
  const prior = await replay(store, ownerId, input.idempotencyKey, hash);
  if (prior) return customCategorySchema.parse(prior.after);

  const before = await store.findCategory(ownerId, input.categoryId);
  if (!before) throw new LedgerError('NOT_FOUND', 'Category not found.');
  if (before.version !== input.expectedVersion)
    throw new LedgerError('CONFLICT', 'Category changed. List categories again.');
  if (!before.active) throw new LedgerError('CONFLICT', 'Category is already archived.');

  const blockingRecurring = await store.findActiveRecurringByCategory(ownerId, before.key);
  if (blockingRecurring.length > 0)
    throw new LedgerError(
      'CONFLICT',
      'Cannot archive a category used by active recurring schedules. Update or pause those schedules first.',
      { blockingRecurring },
    );

  const after = customCategorySchema.parse({
    ...before,
    active: false,
    version: before.version + 1,
    updatedAt: now.toISOString(),
  });
  return commitCategory(store, {
    kind: 'category',
    ownerId,
    key: input.idempotencyKey,
    hash,
    before,
    after,
  });
}
