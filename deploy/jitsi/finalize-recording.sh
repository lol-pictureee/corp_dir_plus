#!/bin/sh
set -eu

root=/storage/recordings
case "$1" in
    "$root"/*) ;;
    *) exit 1 ;;
esac
session=${1#"$root"/}
case "$session" in
    ''|.|..|*/*|*[!a-zA-Z0-9_-]*) exit 1 ;;
esac
[ -f "$1/metadata.json" ] && : > "$1/.corp-finalized"
