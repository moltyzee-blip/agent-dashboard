// Shows the agent dashboard in a side panel. The server ships inside this extension and runs on
// the editor's own copy of Node, so there is nothing else to install.
const vscode = require('vscode');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { version: RELEASE } = require('./package.json');

const PORT = vscode.workspace.getConfiguration('agentDashboard').get('port') || 4777;
const ORIGIN = `http://localhost:${PORT}`;
const DATA = path.join(os.homedir(), '.agent-dashboard');
const sleep = ms => new Promise(r => setTimeout(r, ms));

const getState = () => new Promise(done => {
  const req = http.get(ORIGIN + '/api/state', { timeout: 5000 }, res => {
    let s = ''; res.setEncoding('utf8'); res.on('data', d => { s += d; });
    res.on('end', () => { try { const j = JSON.parse(s); done(res.statusCode === 200 && Array.isArray(j.agents) ? j : null); } catch { done(null); } });
  });
  req.on('timeout', () => req.destroy()); req.on('error', () => done(null));
});
const older = (a, b) => { const x = String(a || '0').split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0); return false; };

async function startServer() {
  fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
  const log = fs.openSync(path.join(DATA, 'server.log'), 'w');
  // Detached, so closing this window does not stop it for other windows or the browser.
  const p = spawn(process.execPath, [path.join(__dirname, 'server.mjs')], { detached: true, stdio: ['ignore', log, log], cwd: DATA, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PORT: String(PORT), IDLE_EXIT: '1' } });
  p.on('error', () => {}); p.unref(); fs.closeSync(log);
  for (let i = 0; i < 40; i++) { await sleep(250); if (await getState()) return true; }
  return false;
}
// Only ever stops a process that says it is this server and whose command line agrees.
const stopServer = async s => {
  if (s?.app !== 'agent-dashboard' || !Number.isInteger(s.pid)) return false;
  const cmd = await new Promise(r => execFile('/bin/ps', ['-o', 'command=', '-p', String(s.pid)], (e, out) => r(e ? '' : out)));
  if (!cmd.includes('server.mjs')) return false;
  try { process.kill(s.pid); } catch { return false; }
  for (let i = 0; i < 20 && await getState(); i++) await sleep(150);
  return true;
};

function page(theme) {
  const nonce = [...Array(24)].map(() => Math.random().toString(36)[2]).join('');
  return `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${ORIGIN}; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'">
<style>html,body{height:100%;margin:0;padding:0;overflow:hidden}iframe{border:0;width:100%;height:100%;display:block}</style></head>
<body><iframe src="${ORIGIN}/?theme=${theme}" title="Agents"></iframe>
<script nonce="${nonce}">const api=acquireVsCodeApi();addEventListener('message',e=>{if(e.origin==='${ORIGIN}')api.postMessage(e.data)})</script></body></html>`;
}
const down = '<!doctype html><html><body style="padding:16px;font-family:var(--vscode-font-family)"><p>The dashboard did not start.</p><p>Another app may be using its port. You can change the port in Settings under Agent Dashboard. Details are in <code>~/.agent-dashboard/server.log</code>.</p></body></html>';

function activate(context) {
  if (process.platform !== 'darwin') { vscode.window.showWarningMessage('Agent Dashboard only works on macOS for now.'); return; }
  const themeName = () => [vscode.ColorThemeKind.Light, vscode.ColorThemeKind.HighContrastLight].includes(vscode.window.activeColorTheme.kind) ? 'light' : 'dark';
  const open = new Set();
  let starting = null, tab = null;
  const ensure = () => starting ||= (async () => {
    const s = await getState();
    if (s && !older(s.release, RELEASE)) return true;
    if (s && !(await stopServer(s))) return true; // an old copy we cannot replace still beats none
    return startServer();
  })().finally(() => { starting = null; });
  const fill = async webview => { const up = await ensure(); if (open.has(webview)) webview.html = up ? page(themeName()) : down; };
  const attach = (webview, onDispose) => {
    webview.options = { enableScripts: true, localResourceRoots: [] };
    open.add(webview); onDispose(() => open.delete(webview));
    webview.onDidReceiveMessage(m => {
      if (typeof m?.copy === 'string') vscode.env.clipboard.writeText(m.copy);
      if (typeof m?.open === 'string' && m.open.startsWith('https://cursor.com/agents/')) vscode.env.openExternal(vscode.Uri.parse(m.open));
    });
    return fill(webview);
  };

  const bar = vscode.window.createStatusBarItem('agentDashboard.status', vscode.StatusBarAlignment.Left, 0);
  bar.name = 'Agents'; bar.command = 'agentDashboard.show';
  const refresh = async () => {
    const s = await getState();
    if (!s) { bar.text = '$(pulse) Agents off'; bar.tooltip = 'The dashboard is not running. Click to start it.'; bar.show(); return; }
    const by = x => s.agents.filter(a => a.state === x), needs = by('needs'), working = by('working');
    bar.text = `$(pulse) ${working.length} working${needs.length ? `  $(bell-dot) ${needs.length}` : ''}`;
    bar.tooltip = [...needs.map(a => `Needs you: ${a.name} (${a.note})`), ...working.map(a => `Working: ${a.name}`)].join('\n') || 'No agents running';
    bar.show();
  };
  const timer = setInterval(refresh, 10000);

  context.subscriptions.push(bar, { dispose: () => clearInterval(timer) },
    vscode.window.registerWebviewViewProvider('agentDashboard.view', { resolveWebviewView: v => attach(v.webview, f => v.onDidDispose(f)).then(refresh) }, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand('agentDashboard.show', async () => { await ensure(); for (const w of open) if (w.html === down) fill(w); await vscode.commands.executeCommand('agentDashboard.view.focus'); refresh(); }),
    vscode.commands.registerCommand('agentDashboard.openTab', () => {
      if (tab) return tab.reveal();
      const p = tab = vscode.window.createWebviewPanel('agentDashboard.tab', 'Agents', vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true });
      p.onDidDispose(() => { tab = null; });
      return attach(p.webview, f => p.onDidDispose(f));
    }),
    vscode.commands.registerCommand('agentDashboard.openBrowser', async () => { if (await ensure()) vscode.env.openExternal(vscode.Uri.parse(ORIGIN)); }),
    vscode.commands.registerCommand('agentDashboard.stop', async () => {
      const ok = await stopServer(await getState()); refresh();
      vscode.window.showInformationMessage(ok ? 'Dashboard stopped. It starts again when you open the panel or a new window.' : 'The dashboard was not running.');
    }),
    vscode.window.onDidChangeActiveColorTheme(() => { for (const w of open) fill(w); }));
  ensure().then(refresh);
}
module.exports = { activate, deactivate() {} };
