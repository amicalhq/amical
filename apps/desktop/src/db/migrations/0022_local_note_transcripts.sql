ALTER TABLE `note_recordings` ADD `audio_delete_after_ms` integer;--> statement-breakpoint
ALTER TABLE `note_recordings` ADD `pauses` text;--> statement-breakpoint
ALTER TABLE `note_transcript_segments` ADD `engine` text;--> statement-breakpoint
ALTER TABLE `note_transcripts` ADD `engines` text;--> statement-breakpoint
ALTER TABLE `note_transcripts` ADD `processed_ms` text;