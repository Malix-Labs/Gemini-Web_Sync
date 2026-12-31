#!/usr/bin/env bash
set -euo pipefail

: "${WEBHOOK_URL:?Missing WEBHOOK_URL}"
: "${WEBHOOK_SECRET:?Missing WEBHOOK_SECRET}"
: "${REPO_NAME:?Missing REPO_NAME}"

PATH_PREFIX="${PATH_PREFIX:-agents/}"
EVENT_NAME="${EVENT_NAME:-push}"
OLD_SHA="${OLD_SHA:-}"
NEW_SHA="${NEW_SHA:-}"
EVENT_PATH="${GITHUB_EVENT_PATH:-}"

if [ -n "$EVENT_PATH" ] && [ -f "$EVENT_PATH" ]; then
	if [ -z "$OLD_SHA" ]; then
		OLD_SHA=$(jq -r '.before // ""' "$EVENT_PATH")
	fi
	if [ -z "$NEW_SHA" ]; then
		NEW_SHA=$(jq -r '.after // ""' "$EVENT_PATH")
	fi
	if [ "$EVENT_NAME" = "push" ]; then
		commit_count=$(jq '(.commits // []) | length' "$EVENT_PATH")
		match_count=$(jq --arg prefix "$PATH_PREFIX" '
			[
				(.commits // [])[]
				| ((.added // []) + (.modified // []) + (.removed // []))[]
				| select(startswith($prefix))
			] | length
		' "$EVENT_PATH")
		if [ "$match_count" -eq 0 ] && [ "$commit_count" -lt 20 ]; then
			echo "No changed files matched prefix '$PATH_PREFIX'; skipping."
			exit 0
		fi
	fi
fi

: "${NEW_SHA:?Missing NEW_SHA}"

payload=$(jq -nc \
	--arg secret "$WEBHOOK_SECRET" \
	--arg repo "$REPO_NAME" \
	--arg oldSha "$OLD_SHA" \
	--arg newSha "$NEW_SHA" \
	'{secret: $secret, repo: $repo, oldSha: $oldSha, newSha: $newSha}')

# Omit -X POST and --post302 so curl switches to GET on Apps Script's 302 redirect.
response=$(curl -fsSL --max-time 30 \
	-H 'Content-Type: application/json' \
	--data-binary "$payload" \
	"$WEBHOOK_URL")

if ! echo "$response" | jq -e '.ok == true' >/dev/null 2>&1; then
	echo "Error: Apps Script webhook returned failure: $response" >&2
	exit 1
fi

echo "$response" | jq -c '{ok, action, count}'
