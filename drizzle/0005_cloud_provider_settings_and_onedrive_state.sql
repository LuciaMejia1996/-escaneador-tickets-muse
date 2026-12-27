CREATE TABLE cloud_settings (
  id INTEGER PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'google_drive'
);
--> statement-breakpoint
INSERT INTO cloud_settings (id, provider) VALUES (1, 'google_drive');
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN onedrive_status TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN onedrive_file_id TEXT;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN onedrive_url TEXT;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN onedrive_folder TEXT;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN onedrive_error TEXT;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN onedrive_uploaded_at INTEGER;
