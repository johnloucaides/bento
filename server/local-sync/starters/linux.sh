#!/bin/sh
# Start the bento sync server on Linux: double-click and choose "Run in
# terminal", or run it from a terminal.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node is not installed. Install version 22.13 or newer, then run this again."
else
  node "__FILE__" "$@"
fi
printf '\nPress Enter to close this window. '
read -r _
