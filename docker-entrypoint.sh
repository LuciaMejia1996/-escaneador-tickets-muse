#!/bin/sh
# Prepara la carpeta de datos y arranca la app sin permisos de administrador.
set -e
DATA_DIR="${DATA_DIR:-/data}"
export DATA_DIR
mkdir -p "$DATA_DIR"

# Sin disco permanente, los tickets se borrarían en cada actualización.
if ! mountpoint -q "$DATA_DIR"; then
  if [ -n "$RAILWAY_ENVIRONMENT_NAME$RENDER" ]; then
    echo "Falta el disco: añade un volumen montado en $DATA_DIR antes de arrancar, o se perderían los tickets." >&2
    exit 1
  fi
  echo "Aviso: $DATA_DIR no es un volumen; los tickets se perderán al borrar el contenedor." >&2
fi

# Railway y otros montan el disco como root: se le da a «node» y se deja root.
if [ "$(id -u)" = 0 ]; then
  [ "$(stat -c %U "$DATA_DIR")" = node ] || chown -R node:node "$DATA_DIR"
  export HOME=/home/node
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"
