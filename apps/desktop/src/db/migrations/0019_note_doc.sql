CREATE TABLE `note_doc` (
	`note_id` text PRIMARY KEY NOT NULL,
	`doc_id` text NOT NULL,
	`format` integer NOT NULL,
	`state` blob NOT NULL,
	FOREIGN KEY (`note_id`) REFERENCES `notes`(`id`) ON UPDATE no action ON DELETE cascade
);
