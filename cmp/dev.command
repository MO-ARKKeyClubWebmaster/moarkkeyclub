#!/bin/bash
# Double-click to preview CMP locally on port 5174.
# The page will call the LIVE Worker at moark-cmp-api.workers.dev,
# so this is a working preview before pushing.
cd "$(dirname "$0")"
PORT=5174
echo ""
echo "  CMP local preview: http://localhost:$PORT"
echo "  Ctrl-C to stop"
echo ""
# Python's http.server handles directory indexing and query strings fine.
if command -v python3 >/dev/null 2>&1; then
  python3 -m http.server $PORT
else
  python -m SimpleHTTPServer $PORT
fi
