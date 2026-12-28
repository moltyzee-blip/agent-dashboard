#!/usr/bin/env node
// Runs the dashboard on made-up agents in a throwaway home folder. Useful for screenshots and for
// working on the page without Claude Code or Grok installed. Usage: npm run demo   (Ctrl+C to stop)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-dashboard-demo-'))), now = Date.now(), MIN = 60e3;
const at = (...p) => { const f = path.join(home, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); return f; };
const write = (p, body) => fs.writeFileSync(at(p), body);
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const kids = [];

// A live session needs a live process called "claude", so borrow one that only sleeps.
fs.symlinkSync('/bin/sleep', at('bin/claude'));
function session(n, { title, task, steps, reply, start, live, branch, repo, headless }) {
  const cwd = path.join(home, repo || 'work'), lines = [], iso = t => new Date(t).toISOString();
  fs.mkdirSync(cwd, { recursive: true });
  if (branch) { fs.mkdirSync(path.join(home, 'shop-app/.git/worktrees', repo), { recursive: true }); fs.writeFileSync(path.join(cwd, '.git'), `gitdir: ${home}/shop-app/.git/worktrees/${repo}`); fs.writeFileSync(path.join(home, 'shop-app/.git/worktrees', repo, 'HEAD'), `ref: refs/heads/${branch}\n`); }
  const base = { cwd, entrypoint: headless ? 'sdk-cli' : 'cli' }, end = live ? now - 4000 : start + steps.length * 2.4 * MIN;
  lines.push({ ...base, type: 'user', timestamp: iso(start), message: { role: 'user', content: task } });
  if (title) lines.push({ type: 'ai-title', aiTitle: title });
  steps.forEach(([name, input], i) => {
    const t = start + (end - start) * (i + 1) / steps.length, last = live && i === steps.length - 1;
    lines.push({ ...base, type: 'assistant', timestamp: iso(t), message: { id: `m${n}-${i}`, model: 'claude-opus-5-6', stop_reason: 'tool_use', usage: { input_tokens: 40000 + i * 3000, output_tokens: 900 }, content: [{ type: 'tool_use', id: `t${n}-${i}`, name, input }] } });
    if (!last) lines.push({ ...base, type: 'user', timestamp: iso(t + 1000), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}-${i}`, content: 'ok' }] } });
  });
  if (reply) lines.push({ ...base, type: 'assistant', timestamp: iso(end), message: { id: `m${n}-r`, model: 'claude-opus-5-6', stop_reason: 'end_turn', usage: { input_tokens: 60000, output_tokens: 400 }, content: [{ type: 'text', text: reply }] } });
  write(`.claude/projects/demo/${id(n)}.jsonl`, lines.map(l => JSON.stringify(l)).join('\n') + '\n');
  if (live) {
    const p = spawn(path.join(home, 'bin/claude'), ['86400'], { stdio: 'ignore' }); kids.push(p);
    write(`.claude/sessions/${p.pid}.json`, JSON.stringify({ pid: p.pid, sessionId: id(n), cwd, startedAt: start, entrypoint: base.entrypoint, name: title, nameSource: title ? 'auto' : 'derived', status: live, statusUpdatedAt: now }));
  }
}
const many = (n, list) => Array.from({ length: n }, (_, i) => list[i % list.length]);
const code = [['Read', { file_path: 'src/cart.ts' }], ['Edit', { file_path: 'src/cart.ts' }], ['Bash', { command: 'npm test', description: 'Run the test suite' }], ['Grep', { pattern: 'applyDiscount' }]];
session(1, { headless: true, live: 'busy', branch: 'feat/checkout', repo: 'wt-checkout', start: now - 18 * MIN, task: 'Build the new checkout page.', steps: [...many(40, code), ['Bash', { command: 'npm run build', description: 'Build the checkout page' }]] });
session(2, { headless: true, live: 'busy', branch: 'feat/search', repo: 'wt-search', start: now - 16 * MIN, task: 'Add product search.', steps: [...many(26, code), ['Edit', { file_path: 'src/search/index.ts' }]] });
session(3, { headless: true, branch: 'feat/emails', repo: 'wt-emails', start: now - 40 * MIN, task: 'Write the order emails.', steps: many(9, code), reply: 'All four order emails are done and the tests pass.' });
session(4, { live: 'waiting', title: 'Upgrade the payment library', start: now - 55 * MIN, task: 'Upgrade the payment library.', steps: [...many(12, code), ['AskUserQuestion', { questions: [{ question: 'Keep support for the old API version?' }] }]] });
session(5, { live: 'idle', title: 'Plan the holiday sale', start: now - 150 * MIN, task: 'Help me plan the holiday sale.', steps: many(6, code), reply: 'The plan is ready: three emails, two banners and one bundle.' });
session(6, { title: 'Fix the slow product page', start: now - 260 * MIN, task: 'The product page is slow.', steps: many(14, code), reply: 'The page now loads in 0.9 seconds, down from 3.4.' });

const bot = 'Library/Application Support/Grok Bot/sand-client-persistence';
const blob = (name, value) => write(`${bot}/${name.replace(/\W/g, '')}.kblob`, JSON.stringify('sand.client.slice.account.demo.' + name) + '\n' + JSON.stringify({ value }));
const say = (t, content, requestId) => ({ kind: 'send-message', id: 'm' + t, timestampMs: now - t * MIN, requestId, message: { type: 'text', content } });
const ask = (t, content) => ({ kind: 'message', id: 'u' + t, role: 'user', timestampMs: now - t * MIN, content });
const bots = [
  ['Shop · Lead Developer', 1, 0, [ask(45, 'Ship checkout, search and emails today.'), say(44, 'Splitting this across three workers.', 'req-shop'), say(22, 'One of three done: the order emails are finished and tested.', 'req-shop')]],
  ['Support · Inbox', 6, 2, [ask(70, 'Sort the new tickets.'), say(6, 'Two refunds need your approval before I reply.')]],
  ['Research · Competitors', 95, 0, [ask(110, 'Any pricing changes this week?'), say(95, 'Two stores cut shipping fees. Summary is in your notes.')]],
];
blob('roster.last-roster', { rows: bots.map(([name, ago, unread], i) => ({ id: id(100 + i), name, description: 'Demo agent', unreadCount: unread, lastActivityAt: now - ago * MIN, createdAt: now - 9e8 })) });
bots.forEach(([, , , entries], i) => blob('transcript.replicas.' + id(100 + i), { entries }));
blob('weekly-usage.cache', { reading: { readAtMs: now, usage: { percentUsed: 31, nextResetMs: now + 3 * 864e5, grokPlanLabel: 'Demo' } } });
// The first three are the commands that launched the workers above.
write('.grokbot/local-exec-daemon.log', [...[40, 18, 16].map(m => [now - m * MIN - 2000, 3000]), ...Array.from({ length: 60 }, (_, i) => [now - (42 - i * 0.7) * MIN, 900])].map(([startEpochMs, durationMs]) => JSON.stringify({ serverRequestId: 'req-shop', startEpochMs, durationMs, outcome: 'ok' })).join('\n') + '\n');

const db = new DatabaseSync(at('Library/Application Support/Cursor/User/globalStorage/state.vscdb'));
db.exec('create table composerHeaders (composerId text, createdAt int, lastUpdatedAt int, isArchived int, isSubagent int, recency int, value text); create table cursorDiskKV (key text, value blob); create table ItemTable (key text, value blob)');
db.prepare('insert into composerHeaders values (?,?,?,0,0,?,?)').run(id(200), now - 3e7, now - 130 * MIN, now, JSON.stringify({ name: 'Explain the tax settings', subtitle: 'Read tax.ts and rates.json' }));
db.prepare('insert into cursorDiskKV values (?,?)').run('composerData:' + id(200), JSON.stringify({ status: 'completed' }));
db.prepare('insert into ItemTable values (?,?)').run('cloudAgentRepository.agents.demo', JSON.stringify([{ bcId: 'bc-demo', name: 'Landing page for the spring launch', status: 1, createdAt: now - 25 * MIN, updatedAt: now - MIN, branchName: 'spring-landing' }]));
db.close();

const server = spawn(process.execPath, [path.join(import.meta.dirname, '../server.mjs')], { stdio: 'inherit', env: { ...process.env, HOME: home, PORT: process.env.PORT || '4778' } });
const stop = () => { for (const k of [...kids, server]) k.kill(); fs.rmSync(home, { recursive: true, force: true }); process.exit(); };
process.on('SIGINT', stop); process.on('SIGTERM', stop); server.on('exit', stop);
