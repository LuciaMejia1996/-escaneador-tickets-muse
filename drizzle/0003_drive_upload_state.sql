ALTER TABLE tickets ADD COLUMN drive_status TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN drive_file_id TEXT;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN drive_url TEXT;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN drive_folder TEXT;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN drive_error TEXT;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN drive_started_at INTEGER;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN drive_uploaded_at INTEGER;
