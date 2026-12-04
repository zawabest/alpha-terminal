ALTER TABLE `fusion_checks` ADD COLUMN `notify_threshold_pct` real;
--> statement-breakpoint
ALTER TABLE `fusion_checks` ADD COLUMN `notified` integer;
