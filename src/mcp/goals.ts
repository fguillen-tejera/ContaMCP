import { z } from 'zod';
import type { Diagnostics } from '../diagnostics';
import {
  contributeSchema,
  createGoalSchema,
  planningListSchema,
  updateGoalSchema,
} from '../domain/planning';
import type { LedgerStore } from '../expenses/store';
import { contributeToGoal, createGoal, listGoals, updateGoal } from '../planning/goals';
import {
  goalResponseSchema,
  ledgerSecurity,
  readAnnotations,
  type ToolRegistrar,
  writeAnnotations,
} from './contracts';
import { type Principal, toolResult } from './results';

const goalOutput = z.object({
  goal: goalResponseSchema.extend({
    savedAmount: z.string(),
    remainingAmount: z.string(),
    reached: z.boolean(),
  }),
});

const listSavingsGoalsOutputSchema = z.object({
  goals: z.array(goalOutput.shape.goal),
  nextAfterId: z.string().nullable(),
});

export function registerGoals(
  server: ToolRegistrar,
  store: LedgerStore,
  principal: Principal,
  diagnostics?: Diagnostics,
) {
  server.registerTool(
    'create_savings_goal',
    {
      description:
        'Create a named savings target with explicit currency and optional deadline (starts at 0 saved; never infer from cash flow).',
      inputSchema: createGoalSchema,
      outputSchema: goalOutput,
      annotations: writeAnnotations,
      _meta: ledgerSecurity('ledger:write'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:write',
        goalOutput,
        async () => ({ goal: await createGoal(store, principal.userId, input) }),
        diagnostics,
      ),
  );
  server.registerTool(
    'list_savings_goals',
    {
      description:
        'List savings goals with explicit allocated saved/remaining amounts and reached flag (not bank balances). Page with nextAfterId.',
      inputSchema: planningListSchema,
      outputSchema: listSavingsGoalsOutputSchema,
      annotations: readAnnotations,
      _meta: ledgerSecurity('ledger:read'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:read',
        listSavingsGoalsOutputSchema,
        () => listGoals(store, principal.userId, input),
        diagnostics,
      ),
  );
  server.registerTool(
    'contribute_to_savings_goal',
    {
      description:
        'Record a user-confirmed deposit or withdrawal allocation on one listed goal using current expectedVersion (does not create a ledger entry). Correct via compensating deposit/withdrawal.',
      inputSchema: contributeSchema,
      outputSchema: goalOutput,
      annotations: { ...writeAnnotations, destructiveHint: true },
      _meta: ledgerSecurity('ledger:write'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:write',
        goalOutput,
        async () => ({ goal: await contributeToGoal(store, principal.userId, input) }),
        diagnostics,
      ),
  );
  server.registerTool(
    'update_savings_goal',
    {
      description:
        'Update a listed goal’s name, target, deadline, or active state using current expectedVersion. Currency is immutable; archiving preserves saved balance.',
      inputSchema: updateGoalSchema,
      outputSchema: goalOutput,
      annotations: { ...writeAnnotations, destructiveHint: true },
      _meta: ledgerSecurity('ledger:write'),
    },
    (input) =>
      toolResult(
        principal,
        'ledger:write',
        goalOutput,
        async () => ({ goal: await updateGoal(store, principal.userId, input) }),
        diagnostics,
      ),
  );
}
