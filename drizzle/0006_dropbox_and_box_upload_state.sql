ALTER TABLE tickets ADD COLUMN dropbox_status TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN dropbox_file_id TEXT;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN dropbox_url TEXT;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN dropbox_folder TEXT;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN dropbox_error TEXT;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN dropbox_started_at INTEGER;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN dropbox_uploaded_at INTEGER;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN box_status TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN box_file_id TEXT;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN box_url TEXT;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN box_folder TEXT;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN box_error TEXT;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN box_started_at INTEGER;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN box_uploaded_at INTEGER;
