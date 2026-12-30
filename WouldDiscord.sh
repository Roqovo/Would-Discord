#!/bin/sh
set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR"
if [ "$1" = "--launch" ]; then
    exec node src/launcher/launcher.mjs --launch
else
    exec node src/launcher/app.mjs "$@"
fi
