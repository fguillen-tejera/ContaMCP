import { z } from 'zod';
import { keySchema } from './mutation.ts';

export const MAX_ACTIVE_CUSTOM_CATEGORIES = 50;
export const MAX_RECLASSIFY_ENTRIES = 25;

export const DEFAULT_CATEGORIES = [
  {
    key: 'food_drink',
    name: 'Food & drinks',
    description: 'Restaurants, cafes, bars, takeout, delivery, and snacks eaten out.',
  },
  {
    key: 'groceries',
    name: 'Groceries',
    description: 'Supermarket, market, pantry staples, and household food/cleaning supplies.',
  },
  {
    key: 'transport',
    name: 'Transport',
    description: 'Fuel, public transit, rideshares, parking, tolls, and vehicle maintenance.',
  },
  {
    key: 'shopping',
    name: 'Shopping',
    description: 'Clothing, electronics, personal items, gifts, and general retail purchases.',
  },
  {
    key: 'entertainment',
    name: 'Entertainment',
    description: 'Streaming, movies, concerts, games, hobbies, and leisure activities.',
  },
  {
    key: 'education',
    name: 'Education',
    description: 'Tuition, courses, books, school supplies, and training.',
  },
  {
    key: 'bills_services',
    name: 'Bills & services',
    description:
      'Utilities, internet, phone, subscriptions, taxes, banking, and professional services.',
  },
  {
    key: 'health',
    name: 'Health',
    description: 'Doctor visits, pharmacy, dental, therapy, lab tests, and medical expenses.',
  },
  {
    key: 'home',
    name: 'Home',
    description: 'Rent, mortgage, repairs, furniture, appliances, and home improvement.',
  },
  {
    key: 'pets',
    name: 'Pets',
    description: 'Pet food, veterinary care, grooming, and pet supplies.',
  },
  {
    key: 'travel',
    name: 'Travel',
    description: 'Flights, lodging, trips, and vacation-related transportation.',
  },
  {
    key: 'other',
    name: 'Other',
    description: 'Fallback when no default or custom category fits.',
  },
] as const;

export const DEFAULT_CATEGORY_KEYS = DEFAULT_CATEGORIES.map((item) => item.key) as [
  (typeof DEFAULT_CATEGORIES)[number]['key'],
  ...(typeof DEFAULT_CATEGORIES)[number]['key'][],
];

const DEFAULT_CATEGORY_KEY_SET: ReadonlySet<string> = new Set(DEFAULT_CATEGORY_KEYS);

export function isDefaultCategory(key: string): boolean {
  return DEFAULT_CATEGORY_KEY_SET.has(key);
}

export const categoryKeySchema = z
  .string()
  .trim()
  .regex(
    /^[a-z][a-z0-9_]{1,47}$/,
    'Use a lowercase category key (2-48 chars: a-z, 0-9, underscores, starting with a letter).',
  )
  .refine(
    (value) => !value.endsWith('_') && !value.includes('__'),
    'Category key cannot end with an underscore or contain consecutive underscores.',
  );

export const categoryNameSchema = z.string().trim().min(1).max(60);
export const categoryDescriptionSchema = z.string().trim().min(1).max(300);

const categoryVersionSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export function normalizeCategoryName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function slugifyCategoryName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');
}

export const defaultCategorySchema = z.strictObject({
  key: z.enum(DEFAULT_CATEGORY_KEYS),
  name: categoryNameSchema,
  description: categoryDescriptionSchema,
});
export type DefaultCategory = z.infer<typeof defaultCategorySchema>;

export const customCategorySchema = z.strictObject({
  id: z.uuid(),
  key: categoryKeySchema,
  name: categoryNameSchema,
  description: categoryDescriptionSchema.nullable(),
  active: z.boolean(),
  version: categoryVersionSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type CustomCategory = z.infer<typeof customCategorySchema>;

export const listCategoriesSchema = z.strictObject({
  includeArchived: z.boolean().default(false),
});
export type ListCategories = z.input<typeof listCategoriesSchema>;

export const createCategorySchema = z.strictObject({
  name: categoryNameSchema.describe('Display name shown to the user, e.g. "Insurance".'),
  key: categoryKeySchema
    .optional()
    .describe(
      'Optional immutable lowercase slug (e.g. "insurance"). Derived from name when omitted.',
    ),
  description: categoryDescriptionSchema
    .nullable()
    .default(null)
    .describe(
      'Optional guidance describing what belongs in this category to improve automatic categorization.',
    ),
  idempotencyKey: keySchema,
});
export type CreateCategory = z.input<typeof createCategorySchema>;

export const updateCategorySchema = z.strictObject({
  categoryId: z.uuid(),
  expectedVersion: categoryVersionSchema,
  idempotencyKey: keySchema,
  changes: z
    .strictObject({
      name: categoryNameSchema.optional(),
      description: categoryDescriptionSchema.nullable().optional(),
      active: z
        .boolean()
        .optional()
        .describe('Set true to reactivate an archived category, or false to archive it.'),
    })
    .refine((changes) => Object.keys(changes).length > 0, 'Provide at least one change.'),
});
export type UpdateCategory = z.input<typeof updateCategorySchema>;

export const archiveCategorySchema = z.strictObject({
  categoryId: z.uuid(),
  expectedVersion: categoryVersionSchema,
  idempotencyKey: keySchema,
});
export type ArchiveCategory = z.input<typeof archiveCategorySchema>;
