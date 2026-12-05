#!/bin/sh
# Prints presentazione.html to an A4 PDF with Chrome (the same renderer tools/flyer.py uses).
# Run from anywhere: investors/build.sh
set -e
cd "$(dirname "$0")"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
[ -x "$CHROME" ] || { echo "Google Chrome is needed and was not found in /Applications" >&2; exit 1; }
OUT="NEOPAS-presentazione-investitori.pdf"
PROFILE="$(mktemp -d)"
"$CHROME" --headless=new --disable-gpu --user-data-dir="$PROFILE" --no-pdf-header-footer \
  --print-to-pdf="$PWD/$OUT" "file://$PWD/presentazione.html" 2>/dev/null
rm -rf "$PROFILE"
echo "$OUT"
