ALTER TABLE `activity_materialization_state` RENAME COLUMN `account_id` TO `user_id`;--> statement-breakpoint
ALTER TABLE `notes` RENAME COLUMN `account_id` TO `user_id`;--> statement-breakpoint
ALTER TABLE `note_recordings` RENAME COLUMN `account_id` TO `user_id`;--> statement-breakpoint
ALTER TABLE `note_views` RENAME COLUMN `account_id` TO `user_id`;--> statement-breakpoint
ALTER TABLE `note_generations` RENAME COLUMN `account_id` TO `user_id`;--> statement-breakpoint
ALTER TABLE `ask_chats` RENAME COLUMN `account_id` TO `user_id`;