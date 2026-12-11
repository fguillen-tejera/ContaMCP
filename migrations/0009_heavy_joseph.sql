-- Add user_categories and rebuild expenses/monthly_budgets/account_mutations for custom categories.
-- D1 always enforces foreign keys (PRAGMA foreign_keys=OFF is ignored), so rebuilding expenses backs
-- up expense_mutations FK-free, drops child-first, restores indexes, and restores audit rows intact.
CREATE TABLE `user_categories` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`key` text NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`active` integer NOT NULL,
	`version` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "category_valid_key" CHECK(length("user_categories"."key") BETWEEN 2 AND 48 AND "user_categories"."key" GLOB '[a-z][a-z0-9_]*' AND "user_categories"."key" NOT GLOB '*[^a-z0-9_]*' AND "user_categories"."key" NOT GLOB '*_' AND "user_categories"."key" NOT GLOB '*__*' AND "user_categories"."key" NOT IN ('food_drink', 'groceries', 'transport', 'shopping', 'entertainment', 'education', 'bills_services', 'health', 'home', 'pets', 'travel', 'other')),
	CONSTRAINT "category_valid_name" CHECK(length(trim("user_categories"."name")) BETWEEN 1 AND 60),
	CONSTRAINT "category_valid_description" CHECK("user_categories"."description" IS NULL OR length(trim("user_categories"."description")) BETWEEN 1 AND 300),
	CONSTRAINT "category_valid_active" CHECK("user_categories"."active" IN (0, 1)),
	CONSTRAINT "category_valid_version" CHECK(typeof("user_categories"."version") = 'integer' AND "user_categories"."version" > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `category_owner_key` ON `user_categories` (`owner_id`,`key`);--> statement-breakpoint
CREATE INDEX `category_owner_active_key` ON `user_categories` (`owner_id`,`active`,`key`);--> statement-breakpoint
CREATE TABLE `__new_account_mutations` (
	`owner_id` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`request_hash` text NOT NULL,
	`kind` text NOT NULL,
	`entity_id` text NOT NULL,
	`version` integer NOT NULL,
	`before_json` text,
	`after_json` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`owner_id`, `idempotency_key`),
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "account_valid_kind" CHECK("__new_account_mutations"."kind" IN ('budget', 'preferences', 'category', 'reclassification')),
	CONSTRAINT "account_valid_version" CHECK(typeof("__new_account_mutations"."version") = 'integer' AND "__new_account_mutations"."version" > 0)
);
--> statement-breakpoint
INSERT INTO `__new_account_mutations`("owner_id", "idempotency_key", "request_hash", "kind", "entity_id", "version", "before_json", "after_json", "created_at") SELECT "owner_id", "idempotency_key", "request_hash", "kind", "entity_id", "version", "before_json", "after_json", "created_at" FROM `account_mutations`;--> statement-breakpoint
DROP TABLE `account_mutations`;--> statement-breakpoint
ALTER TABLE `__new_account_mutations` RENAME TO `account_mutations`;--> statement-breakpoint
CREATE UNIQUE INDEX `account_entity_version` ON `account_mutations` (`owner_id`,`kind`,`entity_id`,`version`);--> statement-breakpoint
CREATE TABLE `__new_expenses` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`source` text DEFAULT 'user' NOT NULL,
	`payment_status` text DEFAULT 'confirmed' NOT NULL,
	`type` text DEFAULT 'expense' NOT NULL,
	`recurring_id` text,
	`occurrence_date` text,
	`description` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`currency` text NOT NULL,
	`date` text NOT NULL,
	`category` text NOT NULL,
	`version` integer NOT NULL,
	`deleted_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "valid_recording_source" CHECK("__new_expenses"."source" IN ('user', 'recurring')),
	CONSTRAINT "valid_payment_status" CHECK("__new_expenses"."payment_status" IN ('confirmed', 'unverified') AND ("__new_expenses"."payment_status" = 'confirmed' OR ("__new_expenses"."source" = 'recurring' AND "__new_expenses"."recurring_id" IS NOT NULL))),
	CONSTRAINT "valid_entry_type" CHECK("__new_expenses"."type" IN ('expense', 'income')),
	CONSTRAINT "valid_occurrence" CHECK(("__new_expenses"."recurring_id" IS NULL AND "__new_expenses"."occurrence_date" IS NULL) OR ("__new_expenses"."recurring_id" IS NOT NULL AND "__new_expenses"."occurrence_date" IS NOT NULL)),
	CONSTRAINT "positive_exact_amount" CHECK(typeof("__new_expenses"."amount_minor") = 'integer' AND "__new_expenses"."amount_minor" BETWEEN 1 AND 999999999999),
	CONSTRAINT "valid_currency" CHECK("__new_expenses"."currency" IN ('MXN', 'USD', 'EUR')),
	CONSTRAINT "valid_description" CHECK(length(trim("__new_expenses"."description")) BETWEEN 1 AND 500),
	CONSTRAINT "positive_version" CHECK(typeof("__new_expenses"."version") = 'integer' AND "__new_expenses"."version" > 0),
	CONSTRAINT "valid_category" CHECK(length("__new_expenses"."category") BETWEEN 2 AND 48 AND "__new_expenses"."category" GLOB '[a-z][a-z0-9_]*' AND "__new_expenses"."category" NOT GLOB '*[^a-z0-9_]*' AND "__new_expenses"."category" NOT GLOB '*_' AND "__new_expenses"."category" NOT GLOB '*__*'),
	CONSTRAINT "valid_date" CHECK("__new_expenses"."date" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND "__new_expenses"."date" BETWEEN '1900-01-01' AND '9999-12-31' AND date("__new_expenses"."date", '+0 days') IS NOT NULL AND date("__new_expenses"."date", '+0 days') = "__new_expenses"."date")
);
--> statement-breakpoint
INSERT INTO `__new_expenses`("id", "owner_id", "source", "payment_status", "type", "recurring_id", "occurrence_date", "description", "amount_minor", "currency", "date", "category", "version", "deleted_at", "created_at", "updated_at") SELECT "id", "owner_id", "source", "payment_status", "type", "recurring_id", "occurrence_date", "description", "amount_minor", "currency", "date", "category", "version", "deleted_at", "created_at", "updated_at" FROM `expenses`;--> statement-breakpoint
CREATE TABLE `__backup_mutations` (
	`owner_id` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`request_hash` text NOT NULL,
	`expense_id` text NOT NULL,
	`version` integer NOT NULL,
	`before_json` text,
	`after_json` text NOT NULL,
	`prev_hash` text,
	`entry_hash` text,
	`created_at` text NOT NULL,
	PRIMARY KEY(`owner_id`, `idempotency_key`)
);
--> statement-breakpoint
INSERT INTO `__backup_mutations`("owner_id", "idempotency_key", "request_hash", "expense_id", "version", "before_json", "after_json", "prev_hash", "entry_hash", "created_at") SELECT "owner_id", "idempotency_key", "request_hash", "expense_id", "version", "before_json", "after_json", "prev_hash", "entry_hash", "created_at" FROM `expense_mutations`;--> statement-breakpoint
DROP TABLE `expense_mutations`;--> statement-breakpoint
DROP TABLE `expenses`;--> statement-breakpoint
ALTER TABLE `__new_expenses` RENAME TO `expenses`;--> statement-breakpoint
CREATE UNIQUE INDEX `entry_recurring_occurrence` ON `expenses` (`owner_id`,`recurring_id`,`occurrence_date`);--> statement-breakpoint
CREATE INDEX `entry_duplicate_lookup` ON `expenses` (`owner_id`,`type`,`currency`,`date`);--> statement-breakpoint
CREATE UNIQUE INDEX `expense_owner_id` ON `expenses` (`owner_id`,`id`);--> statement-breakpoint
CREATE INDEX `expense_owner_date_id` ON `expenses` (`owner_id`,`date`,`id`);--> statement-breakpoint
CREATE INDEX `expense_owner_created_id` ON `expenses` (`owner_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `expense_owner_category_date` ON `expenses` (`owner_id`,`category`,`date`);--> statement-breakpoint
CREATE TABLE `expense_mutations` (
	`owner_id` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`request_hash` text NOT NULL,
	`expense_id` text NOT NULL,
	`version` integer NOT NULL,
	`before_json` text,
	`after_json` text NOT NULL,
	`prev_hash` text,
	`entry_hash` text,
	`created_at` text NOT NULL,
	PRIMARY KEY(`owner_id`, `idempotency_key`),
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`owner_id`,`expense_id`) REFERENCES `expenses`(`owner_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "mutation_positive_version" CHECK("expense_mutations"."version" > 0)
);
--> statement-breakpoint
INSERT INTO `expense_mutations`("owner_id", "idempotency_key", "request_hash", "expense_id", "version", "before_json", "after_json", "prev_hash", "entry_hash", "created_at") SELECT "owner_id", "idempotency_key", "request_hash", "expense_id", "version", "before_json", "after_json", "prev_hash", "entry_hash", "created_at" FROM `__backup_mutations`;--> statement-breakpoint
DROP TABLE `__backup_mutations`;--> statement-breakpoint
CREATE UNIQUE INDEX `mutation_expense_version` ON `expense_mutations` (`expense_id`,`version`);--> statement-breakpoint
CREATE TABLE `__new_monthly_budgets` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`month` text NOT NULL,
	`category` text NOT NULL,
	`currency` text NOT NULL,
	`amount_minor` integer NOT NULL,
	`active` integer NOT NULL,
	`version` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`owner_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "budget_exact_limit" CHECK(typeof("__new_monthly_budgets"."amount_minor") = 'integer' AND "__new_monthly_budgets"."amount_minor" BETWEEN 1 AND 999999999999),
	CONSTRAINT "budget_valid_month" CHECK("__new_monthly_budgets"."month" GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]' AND "__new_monthly_budgets"."month" BETWEEN '1900-01' AND '9999-12' AND substr("__new_monthly_budgets"."month", 6, 2) BETWEEN '01' AND '12'),
	CONSTRAINT "budget_valid_currency" CHECK("__new_monthly_budgets"."currency" IN ('MXN', 'USD', 'EUR')),
	CONSTRAINT "budget_valid_category" CHECK(length("__new_monthly_budgets"."category") BETWEEN 2 AND 48 AND "__new_monthly_budgets"."category" GLOB '[a-z][a-z0-9_]*' AND "__new_monthly_budgets"."category" NOT GLOB '*[^a-z0-9_]*' AND "__new_monthly_budgets"."category" NOT GLOB '*_' AND "__new_monthly_budgets"."category" NOT GLOB '*__*'),
	CONSTRAINT "budget_valid_version" CHECK(typeof("__new_monthly_budgets"."version") = 'integer' AND "__new_monthly_budgets"."version" > 0),
	CONSTRAINT "budget_valid_active" CHECK("__new_monthly_budgets"."active" IN (0, 1))
);
--> statement-breakpoint
INSERT INTO `__new_monthly_budgets`("id", "owner_id", "month", "category", "currency", "amount_minor", "active", "version", "created_at", "updated_at") SELECT "id", "owner_id", "month", "category", "currency", "amount_minor", "active", "version", "created_at", "updated_at" FROM `monthly_budgets`;--> statement-breakpoint
DROP TABLE `monthly_budgets`;--> statement-breakpoint
ALTER TABLE `__new_monthly_budgets` RENAME TO `monthly_budgets`;--> statement-breakpoint
CREATE UNIQUE INDEX `budget_owner_month_category_currency` ON `monthly_budgets` (`owner_id`,`month`,`category`,`currency`);
