CREATE TABLE `note_generations` (
	`id` text PRIMARY KEY NOT NULL,
	`note_id` text NOT NULL,
	`view_id` text NOT NULL,
	`account_id` text,
	`producer` text NOT NULL,
	`trigger` text NOT NULL,
	`replaces_revision` integer,
	`language` text NOT NULL,
	`inputs` text NOT NULL,
	`model_id` text,
	`state` text NOT NULL,
	`progress` text,
	`partials` text,
	`result_content` text,
	`suggested_title` text,
	`note_title` text,
	`created_at_ms` integer NOT NULL,
	`completed_at_ms` integer,
	`error_code` text,
	`applied_at_ms` integer
);
--> statement-breakpoint
CREATE INDEX `note_generations_note_id_idx` ON `note_generations` (`note_id`);--> statement-breakpoint
CREATE TABLE `note_views` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text,
	`note_id` text NOT NULL,
	`schema_version` integer NOT NULL,
	`language` text NOT NULL,
	`body_format` text NOT NULL,
	`content` text NOT NULL,
	`generation_id` text,
	`local_generation_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`revision` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `note_views_note_id_idx` ON `note_views` (`note_id`);--> statement-breakpoint
ALTER TABLE `note_recordings` ADD `summarized_at_ms` integer;