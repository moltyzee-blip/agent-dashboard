# Agent Dashboard

See every Claude Code session and Grok agent on your Mac in one place: what is running, what needs you, and what finished.

![The dashboard, showing made-up demo agents](media/screenshot.png)

It opens as a side panel in VS Code, Cursor or Grok Build, and as a page at http://localhost:4777.

- **Live status** for each agent, with its current step or last reply
- **Who launched what:** Claude workers appear under the Grok agent that started them
- **Details** for each agent: the task, files changed, sub-agents and every recent step
- **A count in the status bar** of how many agents are working and how many need you

## Install

1. Download the `.vsix` file from the [latest release](https://github.com/moltyzee-blip/agent-dashboard/releases/latest).
2. In your editor, press `Cmd+Shift+P` and run **Extensions: Install from VSIX**.
3. Click the bar chart icon in the left bar.

You need macOS. There is nothing else to install, because the server runs on the editor's own copy of Node. You will only see agents from apps you use, so it works with Claude Code alone, Grok alone, or both.

## Privacy

- It reads your agents' files and never changes them.
- It only answers on your own Mac and sends nothing anywhere. Other websites cannot read it.
- Text that looks like a key or password is hidden, but this is a best effort. Prompts, replies and file names are shown as they are, so take care when sharing your screen.
- Any program running on your Mac can open the page, as it has no login. Do not expose the port to a network.
- It writes only to `~/.agent-dashboard`: a log, a process ID, and which agent launched which worker.

## Use your own icons

Put any of these in `~/.agent-dashboard/icons`, as `.svg` or `.png`, and refresh:

`claude` · `grok-bot` · `grok-build`

## Commands

Press `Cmd+Shift+P` and type "Agents":

| Command | What it does |
|---|---|
| Show Side Panel | Opens the panel, starting the dashboard if needed |
| Open in Editor Tab | Opens the full-width view |
| Open in Browser | Opens the same page in your browser |
| Stop Dashboard | Stops the background server |

The server starts with your editor and stops after a day with nobody looking at it. If port 4777 is taken, change it in Settings under Agent Dashboard.

## Where the data comes from

| Source | Read from |
|---|---|
| Claude Code sessions, last 7 days | `~/.claude/sessions`, `~/.claude/projects` |
| Grok Bot agents and weekly usage | `~/Library/Application Support/Grok Bot` |
| Which agent launched a worker | `~/.grokbot/local-exec-daemon.log` |
| Grok Build and Cursor chats, cloud agents | `~/Library/Application Support/Cursor` |

## Limits

- These are private file formats. An app update can break a source, and the page will name any it cannot read.
- Grok Bot does not save a "working" status, so it is worked out from recent messages and commands.
- Cloud agents show only their status as of the last time Grok Build checked.
- Claude Desktop chats are not included, and neither are Cowork tasks or Claude Code sessions that run in the cloud. They live on Claude's servers, and the desktop app does not save their status on your Mac.
- Cowork tasks that run on your Mac are not read yet.

## Development

    npm test                          run the tests
    npm run demo                      run with made-up agents at http://localhost:4778
    npm run package                   build the .vsix into dist/
    ./scripts/package.sh --install    build it and install it in your editors
    ./start.sh, ./stop.sh             run the dashboard without an editor

These need Node 24 or later. There are no dependencies.

This is an independent project. It is not made or endorsed by Anthropic, xAI or Cursor.

## License

MIT
