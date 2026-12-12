CREATE TABLE `note_transcript_segments` (
	`recording_id` text NOT NULL,
	`rev` integer NOT NULL,
	`seq` integer NOT NULL,
	`track` text NOT NULL,
	`start_ms` integer NOT NULL,
	`end_ms` integer,
	`text` text NOT NULL,
	`language` text,
	PRIMARY KEY(`recording_id`, `rev`, `seq`)
);
--> statement-breakpoint
CREATE TABLE `note_transcripts` (
	`recording_id` text NOT NULL,
	`rev` integer NOT NULL,
	`origin` text NOT NULL,
	`state` text NOT NULL,
	`outcome` text,
	`language` text,
	`error_code` text,
	`updated_at_ms` integer NOT NULL,
	PRIMARY KEY(`recording_id`, `rev`)
);
