#!/bin/sh
# Saves the Kunfupay API key into .env without showing it on screen or in the shell history.
#   sh scripts/set-kunfupay-key.sh
printf 'Paste your Kunfupay API key and press Enter: '
stty -echo
read -r K
stty echo
echo
case "$K" in
  kfp_*) ;;
  *) echo "That doesn't look like a Kunfupay key (it starts with kfp_). Nothing was saved."; exit 1 ;;
esac
F="$(cd "$(dirname "$0")/.." && pwd)/.env"
TMP=$(mktemp)
awk -v k="$K" 'BEGIN { done = 0 }
  /^KUNFUPAY_API_KEY=/ { print "KUNFUPAY_API_KEY=" k; done = 1; next }
  { print }
  END { if (!done) print "KUNFUPAY_API_KEY=" k }' "$F" > "$TMP" && cat "$TMP" > "$F" && rm -f "$TMP"
K=
echo "Saved in $F"
