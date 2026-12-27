CREATE TABLE tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT NOT NULL,
  empresa TEXT NOT NULL DEFAULT '',
  tipo TEXT NOT NULL DEFAULT '',
  numero TEXT NOT NULL DEFAULT '',
  fecha TEXT NOT NULL DEFAULT '',
  total TEXT,
  pdf_blob_key TEXT NOT NULL,
  image_blob_key TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
DROP TABLE entries;
