#!/usr/bin/env bash
# Local backup of the Agency OS repo (Run 15 stop-the-bleeding).
#
# Why: there is no git remote yet (push has nowhere to go), so this
# machine's working tree + .git are the only copy. This makes a
# timestamped tar.gz under ~/workspace/backups/agency-os/ (override with
# AGENCY_OS_BACKUP_DIR) including .git history and uncommitted changes.
#
# Excluded: node_modules, .next, .turbo, .port-markers, *.tsbuildinfo,
# and secret-shaped files (.env*, *.pem, *.key, id_rsa*). Note .env*
# also excludes .env.example — it is not a secret and stays recoverable
# from the .git history inside the archive.
#
# This is a local archive on the same machine, NOT an off-site backup.
# It protects against accidental deletion/corruption of the repo, not
# against losing the machine. A real remote is still needed.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_NAME="$(basename "$REPO_ROOT")"
BACKUP_DIR="${AGENCY_OS_BACKUP_DIR:-$HOME/workspace/backups/agency-os}"

case "$BACKUP_DIR" in
  "$REPO_ROOT"|"$REPO_ROOT"/*)
    echo "ERROR: backup dir must not be inside the repo: $BACKUP_DIR" >&2
    exit 1
    ;;
esac

mkdir -p "$BACKUP_DIR"

BRANCH="$(git -C "$REPO_ROOT" branch --show-current 2>/dev/null || echo unknown)"
BRANCH_SAFE="$(printf '%s' "$BRANCH" | tr -c 'A-Za-z0-9._-' '-')"
SHORT="$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo nogit)"
STAMP="$(date +%Y%m%d-%H%M%S)"
ARCHIVE="$BACKUP_DIR/agency-os-${STAMP}-${BRANCH_SAFE}-${SHORT}.tar.gz"

tar -czf "$ARCHIVE" \
  --exclude='*/node_modules' \
  --exclude='*/.next' \
  --exclude='*/.turbo' \
  --exclude='*/.port-markers' \
  --exclude='*.tsbuildinfo' \
  --exclude='*/.env' \
  --exclude='*/.env.*' \
  --exclude='*.pem' \
  --exclude='*.key' \
  --exclude='*id_rsa*' \
  -C "$(dirname "$REPO_ROOT")" "$REPO_NAME"

# Fail loudly if anything excluded/secret-shaped slipped in.
if tar -tzf "$ARCHIVE" | grep -E '(^|/)(node_modules|\.next|\.turbo|\.port-markers)/|(^|/)\.env($|\.)|\.pem$|\.key$|id_rsa' >/dev/null; then
  echo "ERROR: archive contains excluded/secret-shaped paths:" >&2
  tar -tzf "$ARCHIVE" | grep -E '(^|/)(node_modules|\.next|\.turbo|\.port-markers)/|(^|/)\.env($|\.)|\.pem$|\.key$|id_rsa' >&2
  exit 1
fi

( cd "$BACKUP_DIR" && sha256sum "$(basename "$ARCHIVE")" > "$(basename "$ARCHIVE").sha256" )

echo "Archive:  $ARCHIVE"
echo "Size:     $(du -h "$ARCHIVE" | cut -f1)"
echo "Entries:  $(tar -tzf "$ARCHIVE" | wc -l)"
echo "Branch:   $BRANCH"
echo "HEAD:     $(git -C "$REPO_ROOT" log -1 --oneline 2>/dev/null || echo unknown)"
echo "SHA256:   $(cut -d' ' -f1 "$ARCHIVE.sha256")"
