#!/bin/zsh
# Runs the dashboard without an editor, in the background, and opens it. Needs Node 24 or later.
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH" PORT="${PORT:-4777}"
data="$HOME/.agent-dashboard"; url="http://localhost:$PORT"
up() { curl -fs -m 5 -o /dev/null "$url/api/state"; }
if ! up; then
  mkdir -p -m 700 "$data"
  nohup node server.mjs > "$data/server.log" 2>&1 < /dev/null &
  disown
  for i in {1..40}; do up && break; sleep .25; done
fi
up || { echo "Did not start. Log:"; cat "$data/server.log"; exit 1; }
echo "Agent dashboard: $url"
[[ "$1" == --no-open ]] || open "$url"
