DROP INDEX `entry_recurring_occurrence`;--> statement-breakpoint
ALTER TABLE `expenses` ADD `description_norm` text DEFAULT '' NOT NULL;--> statement-breakpoint
UPDATE `expenses` SET `description_norm` = replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower(`description`), 'á', 'a'), 'é', 'e'), 'í', 'i'), 'ó', 'o'), 'ú', 'u'), 'ü', 'u'), 'ñ', 'n'), 'Á', 'a'), 'É', 'e'), 'Í', 'i'), 'Ó', 'o'), 'Ú', 'u'), 'Ü', 'u'), 'Ñ', 'n');--> statement-breakpoint
CREATE UNIQUE INDEX `entry_recurring_occurrence` ON `expenses` (`owner_id`,`recurring_id`,`occurrence_date`) WHERE `recurring_id` IS NOT NULL;
