-- Microsoft OneDrive queda anulado hasta que Muse tenga su conector:
-- no se puede seleccionar, así que si estaba elegido como destino se
-- vuelve a Google Drive, el destino configurado por defecto. Los
-- tickets y su estado en la nube no se tocan.
UPDATE cloud_settings SET provider = 'google_drive' WHERE provider = 'microsoft_onedrive';
