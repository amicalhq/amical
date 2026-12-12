CREATE TABLE `note_generations` (
	`id` text PRIMARY KEY NOT NULL,
	`note_id` text NOT NULL,
	`view_id` text NOT NULL,
	`kind` text NOT NULL,
	`account_id` text,
	`producer` text NOT NULL,
	`trigger` text NOT NULL,
	`language` text NOT NULL,
	`resolved_language` text,
	`request_seq` integer NOT NULL,
	`inputs` text NOT NULL,
	`model_id` text,
	`state` text NOT NULL,
	`step` text,
	`progress` text,
	`partials` text,
	`result_content` text,
	`result_format` text,
	`suggested_title` text,
	`note_title` text,
	`created_at_ms` integer NOT NULL,
	`completed_at_ms` integer,
	`error_code` text,
	`attempts` integer DEFAULT 0 NOT NULL,
	`applied_at_ms` integer
);
--> statement-breakpoint
CREATE INDEX `note_generations_note_id_idx` ON `note_generations` (`note_id`);--> statement-breakpoint
CREATE TABLE `note_views` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text,
	`note_id` text NOT NULL,
	`schema_version` integer NOT NULL,
	`kind` text NOT NULL,
	`language` text NOT NULL,
	`edit_mode` text NOT NULL,
	`body_format` text NOT NULL,
	`content` text NOT NULL,
	`generation_id` text NOT NULL,
	`generated_sha256` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`extra` text,
	`sync_error` text,
	`revision` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `note_views_note_id_idx` ON `note_views` (`note_id`);--> statement-breakpoint
ALTER TABLE `note_recordings` ADD `summarized_at_ms` integer;