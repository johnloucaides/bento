#!/bin/sh
# Double-click to start the bento sync server on a Mac.
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node is not installed. Get the LTS version from https://nodejs.org, then double-click this again."
else
  node "__FILE__" "$@"
fi
printf '\nPress Return to close this window. '
read -r _
