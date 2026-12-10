#!/usr/bin/env bash
# The digitaloracles/cora ref CI bundles in the app and builds cora-box from.
# A v* tag of this repository bundles exactly the server tag in CORA_SERVER, which must be a tag of digitaloracles/cora.
# Any other build takes the cora_ref input of a manual run, else CORA_SERVER when present, else the CORA_REF variable, else main.
# Usage: scripts/server-ref.sh <github ref> [cora_ref input] [CORA_REF variable]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REF="${1:?usage: server-ref.sh <github ref> [cora_ref input] [CORA_REF variable]}"
INPUT="${2:-}"
VARIABLE="${3:-}"
REMOTE="${CORA_SERVER_REMOTE:-https://github.com/digitaloracles/cora.git}"
PIN=""
if [[ -f "$ROOT/CORA_SERVER" ]]; then
  PIN="$(tr -d '[:space:]' < "$ROOT/CORA_SERVER")"
fi

if [[ "$REF" == refs/tags/v* ]]; then
  [[ "$PIN" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "CORA_SERVER must hold a server tag vX.Y.Z, not '$PIN'" >&2; exit 1; }
  [[ -z "$INPUT" || "$INPUT" == "$PIN" ]] || { echo "${REF#refs/tags/} bundles $PIN from CORA_SERVER, not cora_ref=$INPUT" >&2; exit 1; }
  git ls-remote --exit-code --tags "$REMOTE" "refs/tags/$PIN" >/dev/null || { echo "$PIN is not a tag of $REMOTE" >&2; exit 1; }
  echo "$PIN"
elif [[ -n "$INPUT" ]]; then
  echo "$INPUT"
elif [[ -n "$PIN" ]]; then
  echo "$PIN"
elif [[ -n "$VARIABLE" ]]; then
  echo "$VARIABLE"
else
  echo main
fi
