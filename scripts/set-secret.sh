#!/bin/sh
# Saves a secret into .env without showing it on screen or in the shell history.
#   sh scripts/set-secret.sh KUNFUPAY_WEBHOOK_SECRET
NAME="$1"
case "$NAME" in
  [A-Z]*) ;;
  *) echo "Usage: sh scripts/set-secret.sh VARIABLE_NAME"; exit 1 ;;
esac
printf 'Paste the value for %s and press Enter: ' "$NAME"
stty -echo
read -r V
stty echo
echo
[ -n "$V" ] || { echo "Nothing pasted. Nothing was saved."; exit 1; }
F="$(cd "$(dirname "$0")/.." && pwd)/.env"
TMP=$(mktemp)
awk -v n="$NAME" -v v="$V" 'BEGIN { done = 0 }
  index($0, n "=") == 1 { print n "=" v; done = 1; next }
  { print }
  END { if (!done) print n "=" v }' "$F" > "$TMP" && cat "$TMP" > "$F" && rm -f "$TMP"
V=
echo "Saved $NAME in $F"
