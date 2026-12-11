import type { CustomCategory } from '../domain/category';
import type {
  Expense,
  Filter,
  ParsedListExpenses,
  Cursor,
  CorrectionMatch,
  ReclassificationResult,
} from '../domain/expense';
import type { Recurring } from '../domain/planning';
import type { PlanningStore } from '../planning/store';
import type { DuplicateProbe } from './duplicates';
import type { AccountMutationKind, AccountStore } from '../planning/account-store';
import type { Activity, BackupDataset, HistoryInput, Report, ReportRow } from '../domain/insights';
import type { Budget, Preferences } from '../domain/insights';

export type Mutation = {
  ownerId: string;
  key: string;
  hash: string;
  after: Expense;
  /** Pre-fetched previous audit receipt hash (`null` for v1/legacy); omitted triggers lookup on commit. */
  prevHash?: string | null;
  duplicateConfirmation?: { id: string; version: number }[];
  schedule?: { before: Recurring; after: Recurring };
  restore?: boolean;
} & ({ before: null; match?: never } | { before: Expense; match: CorrectionMatch });
export type ReclassificationMutation = {
  ownerId: string;
  key: string;
  hash: string;
  batchId: string;
  recordedAt: string;
  targetCategory: string;
  result: ReclassificationResult;
  verifiedEntries: { id: string; version: number }[];
  updates: { before: Expense; after: Expense }[];
  /** Pre-fetched `${expenseId}:${version}` -> `entryHash` map; omitted triggers lookup on commit. */
  prevHashes?: ReadonlyMap<string, string | null>;
};
export type LedgerStore = PlanningStore &
  AccountStore & {
    findDuplicates(ownerId: string, probe: DuplicateProbe): Promise<Expense[]>;
    findMutation(
      ownerId: string,
      key: string,
    ): Promise<{ hash: string; after: Expense } | undefined>;
    findOccurrence(
      ownerId: string,
      recurringId: string,
      occurrenceDate: string,
    ): Promise<Expense | undefined>;
    findExpense(ownerId: string, id: string): Promise<Expense | undefined>;
    findExpensesByIds(ownerId: string, ids: string[]): Promise<Expense[]>;
    findCorrectionMatches(
      ownerId: string,
      match: CorrectionMatch,
      deleted?: boolean,
    ): Promise<Expense[]>;
    prepareCreate(
      ownerId: string,
      params: { key: string; category: string; probe: DuplicateProbe },
    ): Promise<{
      prior: { hash: string; after: Expense } | undefined;
      category: CustomCategory | undefined;
      duplicates: Expense[];
    }>;
    prepareCorrection(
      ownerId: string,
      params: {
        key: string;
        expenseId: string;
        expectedVersion: number;
        match: CorrectionMatch;
        deleted?: boolean;
        category?: string;
      },
    ): Promise<{
      prior: { hash: string; after: Expense } | undefined;
      expense: Expense | undefined;
      matches: Expense[];
      prevHash: string | null;
      category: CustomCategory | undefined;
    }>;
    prepareReclassification(
      ownerId: string,
      params: {
        key: string;
        category: string;
        entries: readonly { entryId: string; expectedVersion: number }[];
      },
    ): Promise<{
      prior:
        | {
            hash: string;
            kind: AccountMutationKind;
            after: Budget | Preferences | CustomCategory | ReclassificationResult;
          }
        | undefined;
      expenses: Expense[];
      prevHashes: Map<string, string | null>;
      category: CustomCategory | undefined;
    }>;
    commit(mutation: Mutation): Promise<void>;
    commitReclassification(mutation: ReclassificationMutation): Promise<void>;
    list(ownerId: string, filter: ParsedListExpenses, cursor?: Cursor): Promise<Expense[]>;
    totals(
      ownerId: string,
      filter: Filter,
    ): Promise<
      {
        type: Expense['type'];
        currency: Expense['currency'];
        minor: string;
        count: number;
        unverifiedCount: number;
      }[]
    >;
    exportPage(
      ownerId: string,
      type: Expense['type'] | undefined,
      limit: number,
      cursor?: { createdAt: string; id: string },
    ): Promise<Expense[]>;
    report(ownerId: string, input: Report, previousFrom?: string): Promise<ReportRow[]>;
    history(ownerId: string, input: HistoryInput): Promise<Activity[]>;
    exportDataset(
      ownerId: string,
      dataset: Exclude<BackupDataset, 'entries'>,
      limit: number,
      after?: string,
    ): Promise<{ key: string; record: Record<string, unknown> }[]>;
  };
