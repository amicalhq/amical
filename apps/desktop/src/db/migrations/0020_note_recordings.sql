CREATE TABLE `note_recordings` (
	`id` text PRIMARY KEY NOT NULL,
	`note_id` text NOT NULL,
	`account_id` text,
	`processing` text NOT NULL,
	`started_at_ms` integer NOT NULL,
	`duration_ms` integer,
	`tracks` text NOT NULL,
	`audio_state` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `note_recordings_note_id_idx` ON `note_recordings` (`note_id`);