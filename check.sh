#!/bin/sh
# check.ps1 for a Mac: the same steps, without what only builds on Windows (examples/). Opens no audio device.
set -e
cd "$(dirname "$0")"
[ -d app/node_modules ] || { echo 'check: run `npm ci` in app/ first'; exit 1; }
export PATH="$HOME/.cargo/bin:$PATH"
step() { echo "== $1> $2"; (cd "$1" && sh -c "$2") || { echo "check FAILED: $1> $2"; exit 1; }; }
step . 'cargo test --quiet --lib --bins'
step app 'npm run check'
step app 'npm run build'
step app/src-tauri 'cargo test --quiet --lib'
echo 'check passed'
