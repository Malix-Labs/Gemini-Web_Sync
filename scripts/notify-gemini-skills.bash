#!/usr/bin/env bash
set -euo pipefail

: "${WEBHOOK_URL:?Missing WEBHOOK_URL}"
: "${WEBHOOK_SECRET:?Missing WEBHOOK_SECRET}"
: "${REPO_NAME:?Missing REPO_NAME}"

PATH_PREFIX="${PATH_PREFIX:-agents/}"
EVENT_NAME="${EVENT_NAME:-push}"
COMMIT_URL="${COMMIT_URL:-}"
EVENT_PATH="${GITHUB_EVENT_PATH:-}"

if [ -n "$EVENT_PATH" ] && [ -f "$EVENT_PATH" ]; then
	files_json=$(jq -c --arg prefix "$PATH_PREFIX" '
		[
			(.commits // [])[]
			| ((.added // []) + (.modified // []) + (.removed // []))[]
			| select(startswith($prefix))
		] | unique | sort
	' "$EVENT_PATH")
else
	files_json='[]'
fi

if [ "$#" -gt 0 ]; then
	files_json=$(printf '%s\n' "$@" | jq -Rsc 'split("\n") | map(select(length > 0)) | unique | sort')
elif [ "$files_json" = "[]" ]; then
	if [ "$EVENT_NAME" = "workflow_dispatch" ]; then
		files_json='["(manual test dispatch)"]'
	elif [ -n "$EVENT_PATH" ] && [ -f "$EVENT_PATH" ]; then
		commit_count=$(jq '(.commits // []) | length' "$EVENT_PATH")
		if [ "$commit_count" -ge 20 ]; then
			files_json=$(jq -nc --arg p "$PATH_PREFIX" '["(push exceeded 20 commits; inspect " + $p + ")"]')
		else
			echo "No changed files matched prefix '$PATH_PREFIX'; skipping."
			exit 0
		fi
	else
		echo "No files provided and GITHUB_EVENT_PATH is unset." >&2
		exit 1
	fi
fi

payload=$(jq -nc \
	--arg secret "$WEBHOOK_SECRET" \
	--arg repo "$REPO_NAME" \
	--argjson files "$files_json" \
	--arg commitUrl "$COMMIT_URL" \
	'{secret: $secret, repo: $repo, files: $files, commitUrl: $commitUrl}')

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
