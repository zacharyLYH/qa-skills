#!/bin/sh
set -e
ROOT=$(cd -P "$(dirname "$0")/.." && pwd)
BIN_DIR="${HOME}/.local/bin"
SKILL_DIR="${HOME}/.agents/skills"

mkdir -p "$BIN_DIR" "$SKILL_DIR"
ln -sfn "$ROOT/bin/qa" "$BIN_DIR/qa"
ln -sfn "$ROOT/skills/qa-runner" "$SKILL_DIR/qa-runner"

echo "linked $BIN_DIR/qa"
echo "linked $SKILL_DIR/qa-runner"
echo "ensure $BIN_DIR is on PATH"
