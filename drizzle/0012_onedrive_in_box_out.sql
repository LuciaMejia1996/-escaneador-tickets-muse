-- OneDrive ya se conecta como las demás nubes; Box deja de ofrecerse. Las
-- columnas de Box se quedan sin usar: los datos antiguos no se borran.
ALTER TABLE tickets ADD COLUMN onedrive_started_at INTEGER;
--> statement-breakpoint
ALTER TABLE cloud_settings ADD COLUMN onedrive_folder text NOT NULL DEFAULT '';
--> statement-breakpoint
UPDATE cloud_settings SET provider = 'google_drive' WHERE provider = 'box';
--> statement-breakpoint
DELETE FROM cloud_tokens WHERE provider = 'box';
