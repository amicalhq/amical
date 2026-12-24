CREATE TABLE `ask_chats` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text,
	`title` text NOT NULL,
	`created_at_ms` integer NOT NULL,
	`last_question_at_ms` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `ask_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`chat_id` text NOT NULL,
	`role` text NOT NULL,
	`text` text NOT NULL,
	`notes` text NOT NULL,
	`sources` text,
	`suggestions` text,
	`state` text NOT NULL,
	`error` text,
	`created_at_ms` integer NOT NULL,
	FOREIGN KEY (`chat_id`) REFERENCES `ask_chats`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `ask_messages_chat_idx` ON `ask_messages` (`chat_id`,`created_at_ms`);