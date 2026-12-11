import type { McpServer, StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { customCategorySchema } from '../domain/category';
import { categorySchema, expenseSchema } from '../domain/expense';
import { budgetSchema, exportSchema, preferencesSchema } from '../domain/insights';
import { goalSchema, recurringSchema } from '../domain/planning';
import { entryResponseSchema } from './entry-response';
import { consumeValidatedOutput } from './results';

export { entryResponseSchema };
export type ToolRegistrar = Pick<McpServer, 'registerTool'>;

const DRAFT_2020_12 = 'draft-2020-12';
const cachedToolSchemas = new WeakMap<object, StandardSchemaWithJSON>();
const cachedOutputSchemas = new WeakMap<object, StandardSchemaWithJSON>();

function jsonSchemaCacheKey(options: { target: string; libraryOptions?: Record<string, unknown> }) {
  return options.libraryOptions
    ? `${options.target}:${JSON.stringify(options.libraryOptions)}`
    : options.target;
}

export type PrebuiltJsonSchema = {
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
};

// Memoize pure Zod-to-JSON-Schema output across per-request McpServer instances,
// seeding draft-2020-12 from build-time pre-generated schemas when available.
export function cachedSchema<T extends z.ZodType>(
  schema: T,
  prebuilt?: PrebuiltJsonSchema,
  options?: { skipValidatedOutput?: boolean },
): StandardSchemaWithJSON<z.input<T>, z.output<T>> {
  const skipValidated = options?.skipValidatedOutput === true;
  const store = skipValidated ? cachedOutputSchemas : cachedToolSchemas;
  const existing = store.get(schema);
  if (existing) return existing as StandardSchemaWithJSON<z.input<T>, z.output<T>>;
  const std = schema['~standard'];
  const inputCache = new Map<string, Record<string, unknown>>();
  const outputCache = new Map<string, Record<string, unknown>>();
  if (prebuilt?.input) inputCache.set(DRAFT_2020_12, prebuilt.input);
  if (prebuilt?.output) outputCache.set(DRAFT_2020_12, prebuilt.output);
  const wrapped: StandardSchemaWithJSON<z.input<T>, z.output<T>> = {
    '~standard': {
      ...std,
      validate: skipValidated
        ? (value) =>
            consumeValidatedOutput(value, schema)
              ? { value: value as z.output<T> }
              : std.validate(value)
        : std.validate,
      jsonSchema: {
        input(opts) {
          const key = jsonSchemaCacheKey(opts);
          let json = inputCache.get(key);
          if (!json) {
            json = std.jsonSchema.input(opts);
            inputCache.set(key, json);
          }
          return json;
        },
        output(opts) {
          const key = jsonSchemaCacheKey(opts);
          let json = outputCache.get(key);
          if (!json) {
            json = std.jsonSchema.output(opts);
            outputCache.set(key, json);
          }
          return json;
        },
      },
    },
  };
  store.set(schema, wrapped);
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
