#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [ -d "$HOME/.nvm/versions/node" ]; then
  export PATH="$(find "$HOME/.nvm/versions/node" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -1)/bin:$PATH"
fi
[ -d node_modules ] || npm ci
npm run build
if [ -z "${DATABASE_URL:-}" ]; then
  if [ "$(uname -sm)" != "Linux x86_64" ]; then echo 'Set DATABASE_URL or run docker compose up --build.'; exit 1; fi
  umask 077
  root="$PWD/.local-pg"
  bin="$root/node_modules/@embedded-postgres/linux-x64/native/bin"
  mkdir -p "$root"
  if [ ! -x "$bin/postgres" ]; then
    npm install --prefix "$root" --no-audit --no-fund @embedded-postgres/linux-x64@19.0.0-beta.20
  fi
  if [ ! -s "$root/data/PG_VERSION" ]; then
    node -e "console.log(require('crypto').randomBytes(24).toString('hex'))" > "$root/pass"
    "$bin/initdb" -D "$root/data" -U seat --pwfile="$root/pass" -A scram-sha-256 --no-locale -E UTF8
  fi
  "$bin/pg_ctl" -D "$root/data" -l "$root/log" -o "-k '' -h 127.0.0.1 -p 56439" start
  trap '"$bin/pg_ctl" -D "$root/data" -m fast stop' EXIT
  export DATABASE_URL="postgres://seat:$(cat "$root/pass")@127.0.0.1:56439/postgres"
fi
npm run migrate
echo "SeatHold · http://localhost:${PORT:-3100}"
HOST=127.0.0.1 npm start
