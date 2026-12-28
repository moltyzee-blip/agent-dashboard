// Grok: Grok Bot agents (desktop app cache), Grok Build chats and cloud agents (its SQLite state).
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { HOME, MIN, HOUR, DAY, bump, clip, ls, oneLine, readJson, stat, strip } from './util.mjs';
import { describeTool } from './claude.mjs';

const BOT = path.join(HOME, 'Library/Application Support/Grok Bot/sand-client-persistence');
const EXEC_LOG = path.join(HOME, '.grokbot/local-exec-daemon.log');
const STATE_DB = path.join(HOME, 'Library/Application Support/Cursor/User/globalStorage/state.vscdb');
const CURSOR_PROJECTS = path.join(HOME, '.cursor/projects');

const blobs = new Map();
function readBlobs(dir) {
  const out = new Map();
  for (const f of ls(dir)) {
    if (!f.endsWith('.kblob')) continue;
    const p = path.join(dir, f), st = stat(p);
    if (!st) continue;
    let c = blobs.get(p);
    if (!c || c.m !== st.mtimeMs || c.size !== st.size) {
      try {
        const raw = fs.readFileSync(p, 'utf8'), nl = raw.indexOf('\n'), key = JSON.parse(raw.slice(0, nl));
        // Only these three record types are ever parsed; drafts and connector data are left alone.
        const m = /\.(roster\.last-roster|weekly-usage\.cache|transcript\.replicas\.([\w-]+))$/.exec(key);
        c = { m: st.mtimeMs, size: st.size, key: m?.[1], value: m ? JSON.parse(raw.slice(nl + 1)).value : null };
      } catch { if (c) { out.set(c.key, c); } continue; } // caught mid-write: keep the last good copy
      blobs.set(p, c);
    }
    if (c.key) out.set(c.key, c);
  }
  return out;
}

export function entryOf(x) {
  const ts = x.timestampMs || 0;
  if (x.kind === 'message') {
    if (x.role === 'user') return { ts, kind: 'prompt', text: clip(x.content, 600) };
    return { ts, kind: 'handoff', text: clip(x.content, 600) };
  }
  if (x.kind === 'user-attachment') return { ts, kind: 'prompt', text: `Attached ${x.file_name || 'a file'}` };
  if (x.kind === 'send-message') {
    const m = x.message || {};
    if (m.type === 'text') return { ts, kind: 'reply', text: clip(m.content, 600), full: m.content };
    if (m.type === 'widget') return { ts, kind: 'ask', text: oneLine(m.widget?.prompt || 'Asked you a question', 200), open: !x.widgetSkipped && !x.widgetResponse };
    if (m.type === 'publish-approval') return { ts, kind: 'ask', text: `Publish ${m.approval?.slug || 'a site'}: ${m.approval?.status || 'pending'}`, open: /pending|await|request/.test(m.approval?.status || '') };
    return { ts, kind: 'note', text: oneLine(m.text || String(m.type || 'Update').replace(/-/g, ' '), 200) };
  }
  return null;
}

// Shell calls Grok Bot makes on this Mac. Each carries the chat request that caused it.
const exec = { pos: 0, rest: '', requests: new Map() };
function readExec(file) {
  const st = stat(file);
  if (!st) return;
  if (st.size < exec.pos) { exec.pos = 0; exec.rest = ''; }
  if (st.size === exec.pos) return;
  const fd = fs.openSync(file, 'r'), b = Buffer.alloc(st.size - exec.pos);
  const n = fs.readSync(fd, b, 0, b.length, exec.pos); fs.closeSync(fd); exec.pos += n;
  const lines = (exec.rest + b.toString('utf8', 0, n)).split('\n'); exec.rest = lines.pop();
  for (const l of lines) {
    if (l[0] !== '{') continue;
    let j; try { j = JSON.parse(l); } catch { continue; }
    if (!j.startEpochMs || !j.serverRequestId) continue;
    const r = exec.requests.get(j.serverRequestId) || []; r.push({ start: j.startEpochMs, end: j.startEpochMs + (j.durationMs || 0), ok: j.outcome === 'ok' }); exec.requests.set(j.serverRequestId, r);
  }
}

export function pickRequest(requests, start, slack = 15 * MIN) {
  let best = null;
  for (const [id, spans] of requests) for (const s of spans) {
    if (s.start > start + 2000) continue;
    const inside = s.end >= start, gap = start - s.start;
    if (!inside && gap > slack) continue;
    const score = (inside ? 0 : 1e9) + gap;
    if (!best || score < best.score) best = { id, score };
  }
  return best?.id || null;
}

export class Grok {
  constructor(dataDir) {
    this.linkFile = path.join(dataDir, 'links.json');
    this.links = readJson(this.linkFile, {}); // session -> { agent, how }
    this.reqAgent = new Map(); this.sql = { at: 0, local: [], cloud: [] };
  }
  linkFor = ({ id, start, cwd, host }) => {
    const known = this.links[id];
    if (known?.how === 'request') return 'grokbot:' + known.agent;
    const req = pickRequest(exec.requests, start), agent = req && this.reqAgent.get(req);
    let link = agent ? { agent, how: 'request' } : known;
    if (!link && host && host !== 'Grok Bot') return null;
    if (!link && cwd && cwd !== HOME) { // fall back to the agent whose chat names this folder most
      const key = path.basename(cwd); let top = null;
      for (const [a, text] of this.texts || []) { const n = text.split(key).length - 1; if (n && (!top || n > top.n)) top = { a, n }; }
      if (top) link = { agent: top.a, how: 'mention' };
    }
    if (link && JSON.stringify(link) !== JSON.stringify(known)) { this.links[id] = link; try { fs.writeFileSync(this.linkFile, JSON.stringify(this.links, null, 1)); } catch {} }
    return link ? 'grokbot:' + link.agent : null;
  };
  refresh() {
    readExec(EXEC_LOG);
    this.blobs = readBlobs(BOT); this.texts = new Map();
    for (const [k, c] of this.blobs) if (k.startsWith('transcript.')) {
      const a = k.split('.').pop();
      c.text ??= JSON.stringify(c.value.entries); this.texts.set(a, c.text);
      for (const x of c.value.entries) if (x.requestId) this.reqAgent.set(x.requestId, a);
    }
  }
  botAgents(now) {
    const roster = this.blobs.get('roster.last-roster');
    const agents = (roster?.value.rows || []).filter(r => !r.isRemovedFromSidebar).map(r => {
      const entries = this.blobs.get('transcript.replicas.' + r.id)?.value.entries || [];
      const feed = entries.map(entryOf).filter(Boolean), counts = new Map();
      for (const e of feed) bump(counts, e.ts);
      let shells = 0, lastShell = 0;
      for (const [req, spans] of exec.requests) if (this.reqAgent.get(req) === r.id) for (const s of spans) { shells++; lastShell = Math.max(lastShell, s.end); bump(counts, s.start); }
      const last = feed.at(-1), lastAt = Math.max(r.lastActivityAt || 0, last?.ts || 0, lastShell), quiet = now - lastAt;
      let state = 'idle', note = 'Idle';
      if (r.awaitingUserResponse || (last?.kind === 'ask' && last.open)) { state = 'needs'; note = 'Waiting for your answer'; }
      else if ((last?.kind === 'prompt' && now - last.ts < 15 * MIN) || entries.at(-1)?.isStreaming) { state = 'working'; note = 'Replying to you'; }
      else if (now - lastShell < 90e3) { state = 'working'; note = 'Running commands on this Mac'; }
      else if (r.unreadCount > 0) { state = 'needs'; note = `${r.unreadCount} unread message${r.unreadCount > 1 ? 's' : ''}`; }
      const reply = feed.findLast(e => e.kind === 'reply'), prompt = feed.findLast(e => e.kind === 'prompt');
      return {
        id: 'grokbot:' + r.id, family: 'grok', kind: 'Grok Bot', name: r.name || 'Unnamed agent', state, note,
        now: last ? { verb: last.kind === 'prompt' ? 'You asked:' : last.kind === 'handoff' ? 'Briefed another agent:' : '', text: oneLine(last.text) } : r.lastEntry?.text ? { verb: '', text: oneLine(r.lastEntry.text) } : null,
        startedAt: r.createdAt, lastAt, strip: strip(counts, now), tools: shells, live: quiet < 5 * MIN, subs: [],
        detail: () => ({ about: clip(r.description, 2500), lastPrompt: prompt?.text, reply: reply && { text: clip(reply.full, 3000), ts: reply.ts }, feed: feed.slice(-60).reverse().map(({ full, ...e }) => e), files: [] }),
      };
    });
    return { agents, at: roster?.m };
  }
  buildAgents(now) {
    const m = Math.max(stat(STATE_DB)?.mtimeMs || 0, stat(STATE_DB + '-wal')?.mtimeMs || 0);
    if (m && (m !== this.sql.m && now - this.sql.at > 5000)) {
      let db;
      try {
        db = new DatabaseSync(STATE_DB, { readOnly: true, timeout: 500 });
        const str = v => typeof v === 'string' ? v : new TextDecoder().decode(v);
        const local = db.prepare("select composerId, createdAt, lastUpdatedAt, value from composerHeaders where isArchived=0 and isSubagent=0 and lastUpdatedAt > ? order by recency desc limit 40").all(now - 30 * DAY)
          .map(r => ({ ...r, h: JSON.parse(str(r.value)) })).filter(r => r.h.name)
          .map(r => {
            const d = db.prepare('select value from cursorDiskKV where key=?').get('composerData:' + r.composerId), data = d ? JSON.parse(str(d.value)) : {};
            const times = now - r.lastUpdatedAt < DAY ? db.prepare("select json_extract(value,'$.createdAt') t from cursorDiskKV where key >= ? and key < ? and json_valid(value)").all(`bubbleId:${r.composerId}:`, `bubbleId:${r.composerId};`).map(b => Date.parse(b.t) || +b.t || 0) : [];
            return { id: r.composerId, h: r.h, status: data.status, generating: data.generatingBubbleIds?.length > 0, model: data.modelConfig?.modelName, created: r.createdAt, updated: r.lastUpdatedAt, times };
          });
        const cloud = db.prepare("select value from ItemTable where key like 'cloudAgentRepository.agents.%'").all().flatMap(r => JSON.parse(str(r.value))).filter(a => !a.isArchived);
        this.sql = { m, at: now, local, cloud };
      } catch (e) { this.sql = { ...this.sql, at: now, error: e.message }; } finally { try { db?.close(); } catch {} }
    }
    const agents = this.sql.local.map(c => {
      const counts = new Map(); c.times.forEach(t => bump(counts, t));
      const working = (c.generating || c.status === 'generating') && now - c.updated < HOUR;
      const needs = c.h.hasBlockingPendingActions;
      const failed = c.status === 'error';
      return {
        id: 'build:' + c.id, family: 'grok', kind: 'Grok Build', name: c.h.name, state: needs ? 'needs' : working ? 'working' : failed ? 'error' : 'idle',
        note: needs ? 'Waiting for your approval' : working ? 'Working' : failed ? 'Ended with an error' : c.status === 'aborted' ? 'You stopped it' : 'Finished its last reply',
        now: c.h.subtitle ? { verb: '', text: oneLine(c.h.subtitle) } : null, model: c.model, startedAt: c.created, lastAt: c.updated, strip: strip(counts, now), subs: [], live: working,
        detail: () => ({ ...cursorFeed(c.id), files: [] }),
      };
    });
    const CLOUD = { 1: ['working', 'Working in the cloud'], 2: ['done', 'Finished'], 3: ['error', 'Ended with an error'], 4: ['working', 'Starting up'], 5: ['stopped', 'Expired'] };
    for (const a of this.sql.cloud) {
      let [state, note] = CLOUD[a.status] || ['idle', 'Unknown state'];
      if (a.hasPendingInteraction) [state, note] = ['needs', 'Waiting for your answer'];
      const counts = new Map(); bump(counts, a.updatedAt);
      agents.push({
        id: 'cloud:' + a.bcId, family: 'grok', kind: 'Grok cloud agent', name: a.name || 'Cloud agent', state, note, now: null, branch: a.branchName || null, model: a.modelDetails?.modelName === 'default' ? null : a.modelDetails?.modelName,
        startedAt: a.createdAt, lastAt: a.lastMessageActivityAtMs || a.updatedAt, strip: strip(counts, now), subs: [], live: state === 'working', url: /^bc-[\w-]+$/.test(a.bcId) ? 'https://cursor.com/agents/' + a.bcId : null,
        detail: () => ({ feed: [], files: [], cloud: true }),
      });
    }
    return { agents, at: m };
  }
  usage() {
    const c = this.blobs.get('weekly-usage.cache'), u = c?.value?.reading?.usage;
    return u ? { percent: u.percentUsed, resetAt: u.nextResetMs, readAt: c.value.reading.readAtMs, plan: u.grokPlanLabel } : null;
  }
}

function cursorFeed(id) {
  for (const p of ls(CURSOR_PROJECTS)) {
    const f = path.join(CURSOR_PROJECTS, p, 'agent-transcripts', id, id + '.jsonl');
    if (!stat(f)) continue;
    const feed = [];
    for (const l of fs.readFileSync(f, 'utf8').split('\n')) {
      let j; try { j = JSON.parse(l); } catch { continue; }
      for (const b of j.message?.content || []) {
        if (b.type === 'text') { const t = b.text.replace(/<\/?user_query>/g, '').replace(/<(\w+)>[\s\S]*?<\/\1>/g, '').trim(); if (t) feed.push({ ts: 0, kind: j.role === 'user' ? 'prompt' : 'reply', text: clip(t, 600), full: t }); }
        if (b.type === 'tool_use') feed.push({ ts: 0, kind: 'tool', tool: b.name, done: 1, ...describeTool(b.name, b.input) });
      }
    }
    const reply = feed.findLast(e => e.kind === 'reply');
    return { task: feed.find(e => e.kind === 'prompt')?.text, reply: reply && { text: clip(reply.full, 3000), ts: 0 }, feed: feed.slice(-60).reverse().map(({ full, ...e }) => e) };
  }
  return { feed: [] };
}
export { BOT, STATE_DB };
