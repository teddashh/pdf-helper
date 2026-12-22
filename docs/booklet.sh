#!/usr/bin/env bash
# Run from a directory containing input.pdf. Keep any earlier output.
set -euo pipefail
[[ -f input.pdf && ! -e booklet.pdf ]] || { echo "Provide input.pdf and a free booklet.pdf output path." >&2; exit 1; }
api=http://127.0.0.1:3000/api/apps/doctools
jar=$(mktemp)
trap 'rm -f "$jar"' EXIT
upload=$(curl -fsS -c "$jar" --data-binary @input.pdf "$api/uploads?name=input.pdf" | jq -er '.id')
body=$(jq -nc --arg id "$upload" '{tool:"pdf-booklet",uploadIds:[$id],options:{paper:"a4",binding:"left"}}')
job=$(curl -fsS -b "$jar" --json "$body" "$api/jobs" | jq -er '.id')
for attempt in {1..360}
do
  row=$(curl -fsS -b "$jar" "$api/jobs/$job")
  status=$(jq -r '.status' <<< "$row")
  if [[ $status == done ]]; then break; fi
  if [[ $status != queued && $status != running ]]; then
    jq '.error' <<< "$row"
    exit 1
  fi
  sleep 1
done
[[ $status == done ]]
curl -fsS -b "$jar" "$api/jobs/$job/files/booklet.pdf" -o booklet.pdf
