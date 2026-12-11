import type { StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { customCategorySchema } from '../domain/category';
import { categorySchema, expenseSchema } from '../domain/expense';
import { budgetSchema, exportSchema, preferencesSchema } from '../domain/insights';
import { goalSchema, recurringSchema } from '../domain/planning';
import { entryResponseSchema } from './entry-response';

export { entryResponseSchema };

const cachedToolSchemas = new WeakMap<object, StandardSchemaWithJSON>();

function jsonSchemaCacheKey(options: { target: string; libraryOptions?: Record<string, unknown> }) {
  return options.libraryOptions
    ? `${options.target}:${JSON.stringify(options.libraryOptions)}`
    : options.target;
}

// Memoize pure Zod-to-JSON-Schema output across per-request McpServer instances.
export function cachedSchema<T extends z.ZodType>(
  schema: T,
): StandardSchemaWithJSON<z.input<T>, z.output<T>> {
  const existing = cachedToolSchemas.get(schema);
  if (existing) return existing as StandardSchemaWithJSON<z.input<T>, z.output<T>>;
  const std = schema['~standard'];
  const inputCache = new Map<string, Record<string, unknown>>();
  const outputCache = new Map<string, Record<string, unknown>>();
  const wrapped: StandardSchemaWithJSON<z.input<T>, z.output<T>> = {
    '~standard': {
      ...std,
      jsonSchema: {
        input(options) {
          const key = jsonSchemaCacheKey(options);
          let json = inputCache.get(key);
          if (!json) {
            json = std.jsonSchema.input(options);
            inputCache.set(key, json);
          }
          return json;
        },
        output(options) {
          const key = jsonSchemaCacheKey(options);
          let json = outputCache.get(key);
          if (!json) {
            json = std.jsonSchema.output(options);
            outputCache.set(key, json);
          }
          return json;
        },
      },
    },
  };
  cachedToolSchemas.set(schema, wrapped);
  return wrapped;
}

export const readAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export const writeAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export const ledgerSecurity = (scope: 'ledger:read' | 'ledger:write') => ({
  securitySchemes: [
    { type: 'oauth2', scopes: scope === 'ledger:write' ? ['ledger:read', scope] : [scope] },
  ],
});

// Ordinary results expose actionable records; explicit exports retain the audit timestamps.
export const recurringResponseSchema = recurringSchema
  .omit({ createdAt: true, updatedAt: true })
  .strip();
export const goalResponseSchema = goalSchema.omit({ createdAt: true, updatedAt: true }).strip();
export const budgetResponseSchema = budgetSchema.omit({ createdAt: true, updatedAt: true }).strip();
export const savedPreferencesResponseSchema = preferencesSchema
  .omit({ id: true, createdAt: true, updatedAt: true })
  .strip();
export const customCategoryResponseSchema = customCategorySchema
  .omit({ createdAt: true, updatedAt: true })
  .strip();
export const reclassificationResponseSchema = z
  .object({
    category: categorySchema,
    updatedCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
    entries: z.array(entryResponseSchema),
  })
  .strip();

export const entryOutput = z.object({ entry: entryResponseSchema });

export const entryExportOutput = z.object({
  exportedAt: z.string(),
  count: z.number().int(),
  nextCursor: z.string().nullable(),
  format: exportSchema.shape.format,
  consistency: z.literal('live'),
  entries: z.array(expenseSchema).optional(),
  csv: z.string().optional(),
});
export const expenseExportOutput = entryExportOutput
  .omit({ entries: true })
  .extend({ expenses: z.array(expenseSchema).optional() });
