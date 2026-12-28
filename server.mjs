#!/usr/bin/env node
// Agent dashboard. Reads local files only, never writes to any agent, listens on this Mac only.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { claudeAgents } from './lib/claude.mjs';
import { Grok } from './lib/grok.mjs';
import { BUCKET, DATA, DAY, HOME, readJson, stat } from './lib/util.mjs';

const ROOT = import.meta.dirname, PORT = +process.env.PORT || 4777;
const release = readJson(path.join(ROOT, 'package.json'), {}).version || '0.0.0';
fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
const grok = new Grok(DATA);
// Changes when the page's own files do, so open copies can reload themselves.
const version = () => ['index.html', 'app.js', 'style.css'].map(f => Math.round(fs.statSync(path.join(ROOT, 'public', f)).mtimeMs)).join('-');
let snap = null, building = null;

async function build() {
  const now = Date.now(), errors = [];
  const attempt = async (name, fn, empty) => { try { return await fn(); } catch (e) { errors.push({ name, message: e.message }); console.error(name, e); return empty; } };
  await attempt('Grok Bot', () => grok.refresh());
  const claude = await attempt('Claude Code', () => claudeAgents(now, { linkFor: grok.linkFor }), { agents: [], liveCount: 0 });
  const bot = await attempt('Grok Bot', () => grok.botAgents(now), { agents: [] });
  const built = await attempt('Grok Build', () => grok.buildAgents(now), { agents: [] });
  const agents = [...claude.agents, ...bot.agents, ...built.agents], byId = new Map(agents.map(a => [a.id, a]));
  for (const a of agents) if (a.parentId && !byId.has(a.parentId)) a.parentId = null;
  // A Grok agent whose Claude workers are running is itself at work.
  for (const p of bot.agents) {
    const n = claude.agents.filter(a => a.parentId === p.id && a.state === 'working').length;
    if (n && p.state === 'idle') { p.state = 'working'; p.note = `Running ${n} Claude worker${n > 1 ? 's' : ''}`; }
  }
  if (grok.sql.error) errors.push({ name: 'Grok Build', message: grok.sql.error });
  snap = { at: now, byId, body: { app: 'agent-dashboard', release, pid: process.pid, now, version: version(), bucketMs: BUCKET, agents, usage: grok.usage(), errors, sources: [
    { name: 'Claude Code', count: claude.agents.length, at: stat(path.join(HOME, '.claude/projects')) ? now : null },
    { name: 'Grok Bot', count: bot.agents.length, at: bot.at || null },
    { name: 'Grok Build', count: built.agents.length, at: built.at || null }] } };
}
const fresh = async () => { if (!snap || Date.now() - snap.at > 1500) await (building ||= build().finally(() => { building = null; })); return snap; };

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
const FILES = { '/': 'index.html', '/app.js': 'app.js', '/style.css': 'style.css', '/icon.svg': 'icon.svg' };
// Neutral icons ship with the app. A file with the same name in ~/.agent-dashboard/icons replaces one.
function icon(name) {
  for (const ext of ['.svg', '.png']) { const f = path.join(DATA, 'icons', name + ext); if (stat(f)) return f; }
  return path.join(ROOT, 'public/icons', name + '.svg');
}
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);

// Started by the editor, it should not outlive its use: quit after a day with no visitors.
let lastSeen = Date.now();
if (process.env.IDLE_EXIT) setInterval(() => { if (Date.now() - lastSeen > DAY) process.exit(0); }, 10 * 60e3).unref();

const server = http.createServer(async (req, res) => {
  lastSeen = Date.now();
  const send = (code, type, body) => res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors vscode-webview: vscode-file:" }).end(body);
  const json = (code, o) => send(code, 'application/json', JSON.stringify(o));
  try {
    // Other websites open in the browser must not be able to read this.
    if (!HOSTS.has(req.headers.host) || !['same-origin', 'none', undefined].includes(req.headers['sec-fetch-site']) && req.url.startsWith('/api')) return json(403, { error: 'Local access only' });
    if (req.method !== 'GET') return json(405, { error: 'Read only' });
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/api/state') return json(200, (await fresh()).body);
    if (url.pathname === '/api/agent') {
      const a = (await fresh()).byId.get(url.searchParams.get('id'));
      return a ? json(200, { ...a, ...a.detail() }) : json(404, { error: 'That agent is no longer listed' });
    }
    const art = /^\/icons\/(claude|grok-bot|grok-build)$/.exec(url.pathname);
    if (art) { const f = icon(art[1]); return send(200, TYPES[path.extname(f)], fs.readFileSync(f)); }
    const f = FILES[url.pathname];
    if (!f) return json(404, { error: 'Not found' });
    send(200, TYPES[path.extname(f)], fs.readFileSync(path.join(ROOT, 'public', f)));
  } catch (e) { console.error(e); json(500, { error: e.message }); }
});
server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. The dashboard may already be running at http://localhost:${PORT}` : e.message); process.exit(1); });
server.listen(PORT, '127.0.0.1', () => { fs.writeFileSync(path.join(DATA, 'server.pid'), String(process.pid)); console.log(`Agent dashboard: http://localhost:${PORT}`); fresh().catch(console.error); });
