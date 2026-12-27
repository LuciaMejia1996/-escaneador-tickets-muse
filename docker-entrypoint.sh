#!/bin/sh
# Da a «node» los discos montados (Railway y otros los montan como root) y
# arranca la app sin permisos de administrador. Qué carpeta usar, y qué hacer
# si falta el disco, lo decide server/src/config.ts.
set -e
if [ "$(id -u)" = 0 ]; then
  for dir in "$RAILWAY_VOLUME_MOUNT_PATH" "$DATA_DIR" /data; do
    if [ -n "$dir" ] && [ "$dir" != / ] && mountpoint -q "$dir"; then
      find "$dir" ! -user node -exec chown node:node {} +
    fi
  done
  mkdir -p /data && chown node:node /data
  export HOME=/home/node
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"
