CREATE TABLE photo_transfers (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  pc_secret_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'esperando',
  image_blob_key TEXT,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX photo_transfers_code_hash_idx ON photo_transfers (code_hash);
