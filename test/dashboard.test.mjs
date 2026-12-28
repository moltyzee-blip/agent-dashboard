import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mask, oneLine, strip, bump, BUCKET } from '../lib/util.mjs';
import { Transcript, cleanPrompt, describeTool } from '../lib/claude.mjs';
import { pickRequest, entryOf } from '../lib/grok.mjs';

const iso = n => new Date(1.8e12 + n * 1000).toISOString();
const line = o => JSON.stringify(o) + '\n';
const user = (n, content) => line({ type: 'user', timestamp: iso(n), cwd: '/tmp/x', message: { role: 'user', content } });
const bot = (n, id, content, stop, out = 5) => line({ type: 'assistant', timestamp: iso(n), message: { id, model: 'claude-opus-5-6', content, stop_reason: stop, usage: { input_tokens: 10, output_tokens: out } } });
const tmp = body => { const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dash-')), 's.jsonl'); fs.writeFileSync(f, body); return f; };

test('keys are hidden and ordinary text is left alone', () => {
  for (const s of ['sk-ant-api03-abcdefghijklmnop1234', 'curl -H "Authorization: Bearer abcdef1234567890"', 'API_KEY=supersecretvalue99', 'shpat_0123456789abcdef0123']) assert.match(mask(s), /\[hidden\]/, s);
  assert.doesNotMatch(mask('API_KEY=supersecretvalue99'), /supersecret/);
  assert.equal(mask('npm run build && git status'), 'npm run build && git status');
});
test('markdown is flattened for list rows', () => assert.equal(oneLine('**Done:** see [the site](https://x.y) and `app.ts`'), 'Done: see the site and app.ts'));
test('activity lands in the right slot', () => {
  const m = new Map(), now = 1.8e12; bump(m, now); bump(m, now - BUCKET * 3); bump(m, now - BUCKET * 500);
  const s = strip(m, now); assert.equal(s.at(-1), 1); assert.equal(s.at(-4), 1); assert.equal(s.reduce((a, b) => a + b), 2);
});
test('a transcript is read incrementally, including half-written lines', () => {
  const f = tmp(user(0, 'Fix the header')), t = new Transcript(f); t.update();
  assert.equal(t.task, 'Fix the header'); assert.equal(t.open, true);
  const tool = bot(1, 'm1', [{ type: 'tool_use', id: 'a', name: 'Edit', input: { file_path: '/tmp/x/a.css' } }], 'tool_use');
  fs.appendFileSync(f, tool.slice(0, 40)); t.update(); assert.equal(t.tools, 0);
  fs.appendFileSync(f, tool.slice(40)); t.update();
  assert.equal(t.tools, 1); assert.equal(t.pending.size, 1); assert.deepEqual([...t.files.keys()], ['/tmp/x/a.css']);
  fs.appendFileSync(f, user(2, [{ type: 'tool_result', tool_use_id: 'a', is_error: true }]) + bot(3, 'm2', [{ type: 'text', text: 'All done' }], 'end_turn')); t.update();
  assert.equal(t.pending.size, 0); assert.equal(t.feed.find(e => e.kind === 'tool').failed, true); assert.equal(t.open, false); assert.equal(t.reply.text, 'All done');
});
test('tokens are counted once per message, and interruptions are not "finished"', () => {
  const t = new Transcript(tmp(user(0, 'Go') + bot(1, 'm1', [{ type: 'text', text: 'a' }], null, 40) + bot(1, 'm1', [{ type: 'text', text: 'b' }], 'end_turn', 40) + user(2, 'More') + user(3, '[Request interrupted by user]'))); t.update();
  assert.equal(t.out, 40); assert.equal(t.interrupted, true);
});
test('a worker is matched to the shell call that was running when it started', () => {
  const r = new Map([['early', [{ start: 1000, end: 2000 }]], ['owner', [{ start: 50000, end: 900000 }]], ['near', [{ start: 59000, end: 59100 }]]]);
  assert.equal(pickRequest(r, 60000), 'owner'); assert.equal(pickRequest(new Map([['later', [{ start: 99000, end: 99100 }]]]), 60000), null);
});
test('Grok entries map to the feed, and answered questions stop asking', () => {
  assert.equal(entryOf({ kind: 'message', role: 'user', content: 'hi', timestampMs: 5 }).kind, 'prompt');
  assert.equal(entryOf({ kind: 'send-message', message: { type: 'widget', widget: { prompt: 'Which host?' } } }).open, true);
  assert.equal(entryOf({ kind: 'send-message', widgetSkipped: true, message: { type: 'widget', widget: { prompt: 'Which host?' } } }).open, false);
});
test('setup text the app adds is not shown as your prompt', () => assert.equal(cleanPrompt('<browser_instruction># Setup\nlots</browser_instruction>Build me a dashboard'), 'Build me a dashboard'));
test('tools read as plain words', () => assert.deepEqual(describeTool('mcp__claude_ai_Notion__notion-search'), { verb: 'Using', text: 'notion search (Notion)' }));
