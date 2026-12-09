#!/usr/bin/env bash
# Restore a local Agency OS backup made by scripts/backup-local.sh.
#
# Usage: scripts/restore-local.sh <archive.tar.gz> [dest-dir]
#   dest-dir defaults to /tmp/agency-os-restore-<timestamp>.
#   Refuses to extract into a non-empty directory (never overwrites).
# Verifies the .sha256 sidecar when present, then prints the restored
# git HEAD and file count so the restore is proven, not assumed.
set -euo pipefail

ARCHIVE="${1:?usage: restore-local.sh <archive.tar.gz> [dest-dir]}"
DEST="${2:-/tmp/agency-os-restore-$(date +%Y%m%d-%H%M%S)}"

[ -f "$ARCHIVE" ] || { echo "ERROR: archive not found: $ARCHIVE" >&2; exit 1; }

if [ -f "$ARCHIVE.sha256" ]; then
  ( cd "$(dirname "$ARCHIVE")" && sha256sum -c "$(basename "$ARCHIVE").sha256" )
else
  echo "WARNING: no .sha256 sidecar next to archive; skipping checksum verify" >&2
fi

if [ -e "$DEST" ] && [ -n "$(ls -A "$DEST" 2>/dev/null)" ]; then
  echo "ERROR: dest exists and is not empty, refusing to overwrite: $DEST" >&2
  exit 1
fi
mkdir -p "$DEST"

tar -xzf "$ARCHIVE" -C "$DEST"

# Archive contains one top-level repo dir; find it.
REPO_DIR="$(find "$DEST" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
[ -n "$REPO_DIR" ] || { echo "ERROR: no repo dir found in $DEST" >&2; exit 1; }

echo "Restored: $REPO_DIR"
echo "Files:    $(find "$REPO_DIR" -type f | wc -l) (incl. .git)"
echo "Tracked:  $(git -C "$REPO_DIR" ls-files | wc -l)"
echo "HEAD:     $(git -C "$REPO_DIR" log -1 --oneline)"
echo "Branch:   $(git -C "$REPO_DIR" branch --show-current)"
echo "Status:   $(git -C "$REPO_DIR" status --porcelain | wc -l) changed/untracked path(s)"
