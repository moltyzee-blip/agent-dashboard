// Claude Code: live sessions come from ~/.claude/sessions, history from the transcripts.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { HOME, MIN, DAY, bump, clip, ls, oneLine, readJson, repoOf, stat, strip, tilde } from './util.mjs';

const BIG = 20e6, TAIL = 4e6, HEAD = 512e3, FEED = 60;
const SKIP = /^\{"type":"(api-request|data-flow|session-owner|atis-latch|file-history|mode"|permission-mode|cost-state|tools-used|artifact-)/;

export function describeTool(name, input = {}) {
  const file = input.file_path || input.path || input.notebook_path;
  const base = file ? path.basename(file) : '';
  switch (name) {
    case 'Bash': case 'Shell': return { verb: input.description ? '' : 'Running', text: oneLine(input.description || input.command), code: input.description ? oneLine(input.command, 220) : '' };
    case 'Read': return { verb: 'Reading', text: base };
    case 'Edit': case 'StrReplace': case 'NotebookEdit': return { verb: 'Editing', text: base };
    case 'Write': return { verb: 'Writing', text: base };
    case 'Grep': case 'Glob': return { verb: 'Searching for', text: oneLine(input.pattern || input.glob_pattern, 90) };
    case 'WebSearch': return { verb: 'Searching the web for', text: oneLine(input.query || input.search_term, 110) };
    case 'WebFetch': return { verb: 'Reading', text: oneLine(input.url, 110) };
    case 'Agent': case 'Task': return { verb: 'Started a sub-agent:', text: oneLine(input.description, 110) };
    case 'Skill': return { verb: 'Using skill', text: oneLine(input.skill, 60) };
    case 'AskUserQuestion': return { verb: 'Asking you:', text: oneLine(input.questions?.[0]?.question, 160), asks: true };
    default: {
      const m = /^mcp__(.+?)__(.+)$/.exec(name);
      return m ? { verb: 'Using', text: `${m[2].replace(/[_-]/g, ' ')} (${m[1].replace(/^claude_ai_/, '').replace(/[_-]/g, ' ')})` } : { verb: 'Using', text: name };
    }
  }
}

const textOf = c => typeof c === 'string' ? c : Array.isArray(c) ? c.filter(b => b?.type === 'text').map(b => b.text).join('\n') : '';
export const cleanPrompt = s => s.replace(/<(system-reminder|browser_instruction|ide_[a-z_]+|local-command-[a-z]+|command-[a-z]+|task-notification)[^>]*>[\s\S]*?<\/\1>/g, '').trim();

export class Transcript {
  constructor(file) {
    Object.assign(this, { file, pos: 0, rest: Buffer.alloc(0), partial: false, counts: new Map(), feed: [], files: new Map(), pending: new Map(), usage: new Map(), out: 0, tools: 0, prompts: 0 });
  }
  update() {
    const st = stat(this.file);
    if (!st) return false;
    if (st.size < this.pos) Object.assign(this, new Transcript(this.file));
    if (st.size === this.pos) return false;
    const fd = fs.openSync(this.file, 'r');
    try {
      if (this.pos === 0 && st.size > BIG) {
        const b = Buffer.alloc(HEAD); const n = fs.readSync(fd, b, 0, HEAD, 0);
        const cut = b.subarray(0, n).lastIndexOf(10); if (cut > 0) this.lines(b.subarray(0, cut));
        this.partial = true; this.pos = st.size - TAIL; this.dropFirst = true;
      }
      const chunk = Buffer.alloc(4e6);
      while (this.pos < st.size) {
        const n = fs.readSync(fd, chunk, 0, Math.min(chunk.length, st.size - this.pos), this.pos);
        if (!n) break;
        this.pos += n;
        let buf = Buffer.concat([this.rest, chunk.subarray(0, n)]);
        if (this.dropFirst) { const i = buf.indexOf(10); if (i < 0) { this.rest = buf; continue; } buf = buf.subarray(i + 1); this.dropFirst = false; }
        const end = buf.lastIndexOf(10);
        if (end < 0) { this.rest = buf; continue; }
        this.lines(buf.subarray(0, end)); this.rest = Buffer.from(buf.subarray(end + 1));
      }
    } finally { fs.closeSync(fd); }
    return true;
  }
  lines(buf) {
    for (const l of buf.toString('utf8').split('\n')) {
      if (!l || SKIP.test(l)) continue;
      let j; try { j = JSON.parse(l); } catch { continue; }
      this.add(j);
    }
  }
  push(e) { this.feed.push(e); if (this.feed.length > FEED * 2) this.feed.splice(0, FEED); }
  add(j) {
    const ts = Date.parse(j.timestamp) || 0;
    if (j.type === 'ai-title') { this.title = j.aiTitle; return; }
    if (j.type === 'custom-title') { this.title = j.customTitle || this.title; return; }
    if (j.type === 'system') { if (j.subtype === 'away_summary') this.recap = { text: clip(j.content, 700), ts }; return; }
    if (j.type !== 'user' && j.type !== 'assistant') return;
    if (j.cwd) { this.cwd = j.cwd; this.startCwd ||= j.cwd; }
    if (j.entrypoint) this.entrypoint = j.entrypoint;
    if (j.gitBranch && j.gitBranch !== 'HEAD') this.branch = j.gitBranch;
    if (ts) { this.first ||= ts; this.last = Math.max(this.last || 0, ts); }
    const msg = j.message || {};
    if (j.type === 'user') {
      let results = false;
      for (const b of Array.isArray(msg.content) ? msg.content : []) if (b.type === 'tool_result') {
        results = true;
        const p = this.pending.get(b.tool_use_id);
        if (p) { p.done = ts; p.failed = !!b.is_error; this.pending.delete(b.tool_use_id); }
      }
      if (results) { this.open = true; return; }
      if (j.isMeta || j.isCompactSummary) return;
      const raw = textOf(msg.content);
      if (/^\[Request interrupted/.test(raw)) { this.open = false; this.interrupted = true; this.pending.clear(); this.push({ ts, kind: 'note', text: 'Interrupted' }); return; }
      const t = cleanPrompt(raw);
      if (!t) return;
      this.task ||= clip(t, 4000); this.lastPrompt = clip(t, 4000);
      this.open = true; this.interrupted = false; this.failed = false; this.prompts++; bump(this.counts, ts);
      this.push({ ts, kind: 'prompt', text: clip(t, 600) });
      return;
    }
    if (msg.model && msg.model !== '<synthetic>') this.model = msg.model;
    const u = msg.usage;
    if (u && msg.id && msg.model !== '<synthetic>') {
      const prev = this.usage.get(msg.id) || 0, o = u.output_tokens || 0;
      if (o > prev) { this.out += o - prev; this.usage.set(msg.id, o); }
      this.context = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    }
    this.failed = !!j.isApiErrorMessage;
    this.open = msg.stop_reason !== 'end_turn' && !this.failed;
    for (const b of msg.content || []) {
      if (b.type === 'text' && b.text?.trim()) { this.reply = { text: clip(b.text, 3000), ts }; this.push({ ts, kind: this.failed ? 'error' : 'reply', text: clip(b.text, 600) }); bump(this.counts, ts); }
      if (b.type === 'tool_use') {
        const e = { ts, kind: 'tool', tool: b.name, ...describeTool(b.name, b.input) };
        this.tools++; this.pending.set(b.id, e); this.push(e); bump(this.counts, ts);
        if (/^(Edit|Write|NotebookEdit)$/.test(b.name) && b.input?.file_path) this.files.set(b.input.file_path, ts);
      }
    }
  }
}

const transcripts = new Map(), subs = new Map(), git = new Map();
let procs = new Map(), procsAt = 0;
const run = (cmd, args) => new Promise(r => execFile(cmd, args, { timeout: 5000, maxBuffer: 8e6 }, (e, out) => r(e ? null : out)));

async function refreshProcs(now) {
  if (now - procsAt < 4000) return;
  const out = await run('/bin/ps', ['-axo', 'pid=,ppid=,comm=']);
  if (!out) return;
  procs = new Map(out.split('\n').map(l => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean).map(m => [+m[1], { ppid: +m[2], comm: m[3] }]));
  procsAt = now;
}
function hostOf(pid) {
  for (let p = procs.get(pid)?.ppid, i = 0; p > 1 && i < 15; p = procs.get(p)?.ppid, i++) {
    const m = /\/([^/]+)\.app\/Contents\/MacOS\//.exec(procs.get(p)?.comm || '');
    if (m && !/Helper/.test(m[1])) return m[1];
  }
  return null;
}
async function changedFiles(root, now) {
  const c = git.get(root);
  if (c && now - c.at < 15000) return c.n;
  git.set(root, { at: now, n: c?.n ?? null });
  const out = await run('/usr/bin/git', ['--no-optional-locks', '-C', root, 'status', '--porcelain']);
  const n = out == null ? null : out.split('\n').filter(Boolean).length;
  git.set(root, { at: now, n });
  return n;
}
function subAgents(file, now) {
  const dir = path.join(file.replace(/\.jsonl$/, ''), 'subagents');
  return ls(dir).filter(f => f.endsWith('.jsonl')).map(f => {
    const p = path.join(dir, f), st = stat(p);
    if (!st) return null;
    const c = subs.get(p);
    if (c && c.size === st.size && c.finished) return c;
    const meta = readJson(p.replace('.jsonl', '.meta.json'), {});
    const r = { size: st.size, finished: !!meta.finished, name: oneLine(meta.description || meta.agentType || 'Sub-agent', 90), type: meta.agentType, lastAt: st.mtimeMs, working: !meta.finished && now - st.mtimeMs < 3 * MIN };
    subs.set(p, r); return r;
  }).filter(Boolean).sort((a, b) => b.lastAt - a.lastAt).slice(0, 20).map(({ size, finished, ...r }) => r);
}

export async function claudeAgents(now, { root = path.join(HOME, '.claude'), linkAll = () => new Map() } = {}) {
  await refreshProcs(now);
  const live = new Map();
  for (const f of ls(path.join(root, 'sessions'))) {
    if (!/^\d+\.json$/.test(f)) continue;
    const s = readJson(path.join(root, 'sessions', f));
    if (s?.sessionId && /claude/.test(procs.get(s.pid)?.comm || '')) live.set(s.sessionId, s);
  }
  // Newest copy wins: a resumed session can leave a transcript in more than one project folder.
  const found = new Map();
  for (const d of ls(path.join(root, 'projects'))) for (const f of ls(path.join(root, 'projects', d))) {
    if (!f.endsWith('.jsonl')) continue;
    const p = path.join(root, 'projects', d, f), st = stat(p), id = f.slice(0, -6);
    if (!st || (now - st.mtimeMs > 7 * DAY && !live.has(id))) continue;
    if (!found.has(id) || found.get(id).m < st.mtimeMs) found.set(id, { p, m: st.mtimeMs });
  }
  const agents = [], workers = [];
  for (const [id, { p }] of found) {
    let t = transcripts.get(p);
    if (!t) transcripts.set(p, t = new Transcript(p));
    if (t.update()) await new Promise(setImmediate);
    const s = live.get(id);
    if (!t.last || (!s && now - t.last > 7 * DAY)) continue;
    const cwd = s?.cwd || t.startCwd || t.cwd, repo = repoOf(t.cwd || cwd) || repoOf(cwd);
    const headless = (s?.entrypoint || t.entrypoint) === 'sdk-cli', host = s ? hostOf(s.pid) : null;
    const pending = [...t.pending.values()].at(-1);
    const quiet = now - t.last;
    let state, note;
    if (s) {
      const st = s.status || 'idle';
      if (/wait|permission|input|block/.test(st) || (pending?.asks && st !== 'idle')) { state = 'needs'; note = pending?.asks ? 'Asked you a question' : 'Waiting for your approval'; }
      else if (st === 'busy') { state = 'working'; note = quiet > 10 * MIN ? 'No output lately, may be stuck' : 'Working'; }
      else if (st === 'shell') { state = 'idle'; note = 'Its turn is over, a background command is still running'; }
      else { state = 'idle'; note = 'Open, ready for your next message'; }
    } else if (t.failed) { state = 'error'; note = 'Ended with an error'; }
    else if (t.open) { state = 'stopped'; note = t.interrupted ? 'You stopped it' : 'Closed before finishing'; }
    else if (t.interrupted) { state = 'stopped'; note = 'You stopped it'; }
    else { state = 'done'; note = 'Finished'; }
    const lastEvent = t.feed.at(-1);
    let nowLine = null;
    if (state === 'working' || state === 'needs') {
      const e = pending || lastEvent;
      nowLine = e?.kind === 'tool' ? { verb: e.done ? 'Last step:' : e.verb, text: e.done ? e.text || e.tool : e.text, code: e.done ? '' : e.code } : e ? { verb: e.kind === 'prompt' ? 'Starting on' : '', text: oneLine(e.text) } : null;
    } else if (t.reply) nowLine = { verb: '', text: oneLine(t.reply.text) };
    const branch = repo?.branch || t.branch || null;
    const named = s && s.nameSource !== 'derived' ? s.name : null;
    // Finished workers keep their branch name after their folder is cleaned up.
    const gone = !stat(cwd) && branch && !/^(main|master)$/.test(branch);
    const name = headless && branch && (repo?.worktree || gone) ? branch : named || t.title || oneLine((t.task || '').replace(/^You are (an? )?/i, '').replace(/^./, c => c.toUpperCase()), 70) || (s?.name ?? 'Claude session');
    if (headless) workers.push({ id, start: t.first, cwd, host, live: !!s });
    agents.push({
      id: 'claude:' + id, family: 'claude', kind: headless ? 'Claude worker' : 'Claude Code', name, state, note, now: nowLine,
      quietMs: state === 'working' && s?.status === 'busy' ? quiet : 0,
      project: repo?.project || null, branch, folder: tilde(cwd), host, model: t.model || null,
      changed: repo && (s || now - t.last < DAY) ? await changedFiles(repo.root, now) : null,
      startedAt: headless ? t.first : s?.startedAt || t.first, lastAt: Math.max(t.last, s && state !== 'idle' ? s.statusUpdatedAt || 0 : 0),
      parentId: null,
      strip: strip(t.counts, now), tools: t.tools, partial: t.partial, live: !!s,
      subs: subAgents(p, now),
      detail: () => ({ task: t.task, lastPrompt: t.lastPrompt !== t.task ? t.lastPrompt : null, reply: t.reply, recap: t.recap, context: t.context, out: t.out, prompts: t.prompts, files: [...t.files].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([f, ts]) => ({ name: path.basename(f), path: tilde(f), ts })), feed: t.feed.slice(-FEED).reverse(), resume: `cd ${JSON.stringify(cwd)} && claude --resume ${id}` }),
    });
  }
  const parents = linkAll(workers);
  for (const a of agents) a.parentId = parents.get(a.id.slice(7)) || null;
  return { agents, liveCount: live.size };
}
