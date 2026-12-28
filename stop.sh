#!/bin/zsh
# Stops the dashboard, whether a terminal or an editor started it.
pidfile="$HOME/.agent-dashboard/server.pid"; pid=$(cat "$pidfile" 2>/dev/null)
if [[ -n "$pid" ]] && ps -o command= -p "$pid" | grep -q 'server.mjs'; then kill "$pid" && echo "Stopped."; else echo "Not running."; fi
rm -f "$pidfile"
