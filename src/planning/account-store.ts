import type { CustomCategory } from '../domain/category';
import type { ReclassificationResult } from '../domain/expense';
import type { Budget, Preferences } from '../domain/insights';
import type { Recurring } from '../domain/planning';

export type AccountMutation = { ownerId: string; key: string; hash: string } & (
  | { kind: 'budget'; before: Budget | null; after: Budget }
  | { kind: 'preferences'; before: Preferences | null; after: Preferences }
  | { kind: 'category'; before: CustomCategory | null; after: CustomCategory }
);
export type AccountMutationKind = AccountMutation['kind'] | 'reclassification';
export type BudgetKey = Pick<Budget, 'month' | 'category' | 'currency'>;
export type BlockingRecurring = Pick<Recurring, 'id' | 'description' | 'nextDate'>;
export type AccountStore = {
  findBudget(ownerId: string, key: BudgetKey): Promise<Budget | undefined>;
  findPreferences(ownerId: string): Promise<Preferences | undefined>;
  findCategory(ownerId: string, id: string): Promise<CustomCategory | undefined>;
  findCategoryByKey(ownerId: string, key: string): Promise<CustomCategory | undefined>;
  listCategories(ownerId: string, includeArchived: boolean): Promise<CustomCategory[]>;
  findActiveRecurringByCategory(ownerId: string, categoryKey: string): Promise<BlockingRecurring[]>;
  findAccountMutation(
    ownerId: string,
    key: string,
  ): Promise<
    | {
        hash: string;
        kind: AccountMutationKind;
        after: Budget | Preferences | CustomCategory | ReclassificationResult;
      }
    | undefined
  >;
  commitAccount(mutation: AccountMutation): Promise<void>;
  listBudgets(
    ownerId: string,
    month: string,
    includeInactive: boolean,
  ): Promise<{ budget: Budget; spentMinor: string; unverifiedMinor: string; count: number }[]>;
};
