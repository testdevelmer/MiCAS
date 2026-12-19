#!/usr/bin/env bash
# Debian 12 and Ubuntu through 24.04 ship the older HTTP/2 syntax.
set -euo pipefail
version="$(nginx -v 2>&1 | sed -nE 's|.*nginx/([0-9]+\.[0-9]+\.[0-9]+).*|\1|p')"
template="$(dirname "$0")/smdr-insight.conf"
if [[ -n "$version" ]] && dpkg --compare-versions "$version" ge 1.25.1; then
  cat "$template"
else
  sed -e 's/listen 443 ssl;/listen 443 ssl http2;/' -e '/^ *http2 on;/d' "$template"
fi
