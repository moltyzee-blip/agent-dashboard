const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MIN = 60e3, HOUR = 3600e3, DAY = 86400e3;
const LABEL = { working: 'Working', needs: 'Needs you', idle: 'Idle', done: 'Finished', stopped: 'Stopped', error: 'Error' };
const ICON = {
  working: '<circle class="pulse" cx="8" cy="8" r="4" fill="currentColor"/><circle cx="8" cy="8" r="4" fill="currentColor"/>',
  needs: '<path d="M8 1.2 15.4 14.6H.6Z" fill="currentColor"/><path d="M8 6v4M8 11.8v1.2" stroke="#191919" stroke-width="1.6"/>',
  error: '<circle cx="8" cy="8" r="7" fill="currentColor"/><path d="m5.4 5.4 5.2 5.2m0-5.2-5.2 5.2" stroke="#fff" stroke-width="1.7"/>',
  done: '<path d="m2.5 8.5 3.7 3.7 7.3-8" fill="none" stroke="currentColor" stroke-width="2"/>',
  stopped: '<rect x="3.5" y="3.5" width="9" height="9" rx="1.5" fill="currentColor"/>',
  idle: '<circle cx="8" cy="8" r="4.5" fill="none" stroke="currentColor" stroke-width="1.8"/>',
};
const stateTag = (s, label = LABEL[s]) => `<span class="state s-${s}"><svg viewBox="0 0 16 16" aria-hidden="true">${ICON[s]}</svg>${esc(label)}</span>`;

// Inside the editor panel, copying and opening links go through the editor.
const params = new URLSearchParams(location.search), embedded = window.parent !== window;
if (embedded) { document.body.classList.add('embedded'); if (/^(light|dark)$/.test(params.get('theme'))) document.documentElement.style.colorScheme = params.get('theme'); }
const toEditor = m => window.parent.postMessage(m, '*');
let saved = {}; try { saved = JSON.parse(localStorage.getItem('agents') || '{}'); } catch {}
const ui = { family: saved.family || 'all', q: '', picked: location.hash.slice(1) ? decodeURIComponent(location.hash.slice(1)) : null, older: false, open: new Set(), shut: new Set(saved.shut || []) };
const save = () => { try { localStorage.setItem('agents', JSON.stringify({ family: ui.family, shut: [...ui.shut] })); } catch {} };
const ICONS = { claude: ['claude', ''], bot: ['grok-bot', ' app'], build: ['grok-build', ' app'] };
function mark(a, busy = a.state === 'working') {
  const [file, cls] = ICONS[a.family === 'claude' ? 'claude' : a.kind === 'Grok Bot' ? 'bot' : 'build'];
  return `<img class="mark${cls}${busy ? ' busy' : ''}" src="/icons/${file}" alt="${esc(a.kind)}" title="${esc(a.kind)}">`;
}
let data = null, detail = null, failures = 0;

const clock = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function span(ms) {
  if (ms < MIN) return 'under a minute';
  const m = Math.floor(ms / MIN), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return d ? `${d} day${d > 1 ? 's' : ''}` : h ? `${h}h ${m % 60}m` : `${m}m`;
}
const ago = t => !t ? '' : data.now - t < MIN ? 'just now' : span(data.now - t) + ' ago';
// Escapes first, then allows only bold, code and link text through.
const md = s => esc(s).replace(/!?\[([^\]\n]+)\]\([^)\s]*\)/g, '$1').replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/`([^`\n]+)`/g, '<span class="code">$1</span>').replace(/^#+\s+(.*)$/gm, '<b>$1</b>');
const short = n => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? Math.round(n / 1e3) + 'k' : String(n);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

function strip(a) {
  const n = a.strip.length, sum = a.strip.reduce((x, y) => x + y, 0);
  // Square-root height keeps a single action visible beside a burst of fifty.
  const bars = a.strip.map((v, i) => { if (!v) return ''; const h = 4 + 22 * Math.min(1, Math.sqrt(v / 150)); return `<rect x="${i * 4}" y="${27 - h}" width="3" height="${h}"/>`; }).join('');
  return `<svg class="strip ${a.family}" data-strip="${esc(a.id)}" viewBox="0 0 ${n * 4} 28" preserveAspectRatio="none" role="img" aria-label="${plural(sum, 'action')} in the last 6 hours"><line class="base" x1="0" x2="${n * 4}" y1="27.5" y2="27.5"/>${bars}</svg>`;
}
function axis() {
  const slot = data.bucketMs, end = (Math.floor(data.now / slot) + 1) * slot, total = 72 * slot, start = end - total, d = new Date(start);
  d.setMinutes(0, 0, 0); let t = '';
  for (let x = +d + HOUR; x < end - 80 * MIN; x += HOUR) if (new Date(x).getHours() % 2 === 0) t += `<span style="left:${((x - start) / total * 100).toFixed(2)}%">${new Date(x).toLocaleTimeString([], { hour: 'numeric' })}</span>`;
  return `<div class="axis"><span></span><div class="ticks" aria-hidden="true">${t}<span style="left:100%">Now</span></div><span></span></div>`;
}
function row(a, child, kids = []) {
  const time = a.state === 'needs' ? a.note : a.state === 'working' ? (a.quietMs > 10 * MIN ? `No output for ${span(a.quietMs)}` : a.kind === 'Claude worker' ? `Running ${span(data.now - a.startedAt)}` : `Active ${ago(a.lastAt)}`) : ago(a.lastAt);
  const where = [a.kind, a.project !== a.name && a.project].filter(Boolean).join(' · ');
  const now = a.now?.text ? `${a.now.verb ? a.now.verb + ' ' : ''}${a.now.text}` : a.note;
  const shut = kids.length > 0 && ui.shut.has(a.id) && !ui.q, busy = kids.filter(k => k.state === 'working').length, needs = kids.filter(k => k.state === 'needs').length;
  // While collapsed, the parent speaks for its workers.
  const badge = shut ? `<span class="badge">${kids.length}<span class="words"> worker${kids.length === 1 ? '' : 's'}${busy ? `, ${busy} working` : ''}${needs ? `, ${needs} need${needs === 1 ? 's' : ''} you` : ''}</span></span>` : '';
  const twist = kids.length ? `<button class="twist" data-twist="${esc(a.id)}" aria-expanded="${!shut}" aria-label="${shut ? 'Show' : 'Hide'} ${plural(kids.length, 'worker')} of ${esc(a.name)}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3.5 4.5 4.5L6 12.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></button>` : '';
  return `<div class="line${child ? ' child' : ''}">${twist}<button class="row" data-id="${esc(a.id)}" aria-current="${ui.picked === a.id}">
    <span class="who">${mark(a, a.state === 'working' || (shut && busy > 0))}<span class="name"><b>${esc(a.name)}</b>${badge}<small>${esc(where)}</small></span><span class="now">${esc(now)}</span></span>
    ${strip(a)}
    <span class="when">${stateTag(a.state)}<span class="t">${esc(time)}</span></span></button></div>${shut ? '' : kids.map(k => row(k, true)).join('')}`;
}
const matches = a => (ui.family === 'all' || a.family === ui.family) && (!ui.q || [a.name, a.kind, a.project, a.branch, a.folder, a.now?.text, a.note].join(' ').toLowerCase().includes(ui.q));

function board() {
  const all = data.agents, kids = new Map();
  for (const a of all) if (a.parentId) kids.set(a.parentId, [...(kids.get(a.parentId) || []), a]);
  const byId = new Map(all.map(a => [a.id, a])), groups = { needs: [], working: [], recent: [], older: [] };
  const rank = { needs: 0, working: 1 };
  for (const a of all) {
    if (a.parentId && matches(byId.get(a.parentId)) ) continue; // listed under its parent
    if (a.parentId && ui.q && (kids.get(a.parentId) || []).includes(a) && matches(a) === false) continue;
    const children = (kids.get(a.id) || []).filter(k => (ui.family === 'all' || k.family === ui.family) && (matches(k) || matches(a)));
    if (!matches(a)) continue;
    children.sort((x, y) => (rank[x.state] ?? 2) - (rank[y.state] ?? 2) || y.lastAt - x.lastAt);
    const best = Math.min(...[a, ...children].map(x => rank[x.state] ?? 2)), last = Math.max(a.lastAt || 0, ...children.map(k => k.lastAt));
    groups[best === 0 ? 'needs' : best === 1 ? 'working' : data.now - last < DAY || a.live ? 'recent' : 'older'].push({ a, children, last });
  }
  const sect = (key, title) => {
    const g = groups[key].sort((x, y) => y.last - x.last); if (!g.length) return '';
    const n = g.flatMap(x => [x.a, ...x.children]).filter(x => key === 'needs' || key === 'working' ? x.state === key : true).length, rows = g.map(x => row(x.a, false, x.children)).join('');
    if (key !== 'older') return `<div class="group"><h2>${title} <span class="n">${n}</span></h2><div class="card">${rows}</div></div>`;
    const open = ui.older || !!ui.q;
    return `<div class="group"><button class="fold" data-fold aria-expanded="${open}">${title} <span class="n">${n}</span></button>${open ? `<div class="card">${rows}</div>` : ''}</div>`;
  };
  const out = sect('needs', 'Needs you') + sect('working', 'Working now') + sect('recent', 'Last 24 hours') + sect('older', 'Earlier');
  paint($('#board'), axis() + (out || `<div class="card empty">${ui.q ? 'No agents match that search.' : 'No agent activity found yet. Start a Claude Code session or message a Grok agent and it will show up here.'}</div>`));
}
// Repaint only on change, and keep keyboard focus where it was.
function paint(el, html) {
  if (el._html === html) return;
  const f = el.contains(document.activeElement) ? document.activeElement.dataset : {}, key = f.twist ? 'twist' : f.id ? 'id' : null;
  el.innerHTML = html;
  el._html = html;
  if (key) el.querySelector(`[data-${key}="${CSS.escape(f[key])}"]`)?.focus({ preventScroll: true });
  // Tie loops to the page clock, or every repaint would restart them mid-bounce.
  el.querySelectorAll('.busy, .pulse').forEach((x, i) => x.getAnimations().forEach(a => { a.startTime = -i * 130; }));
}

function head() {
  const n = s => data.agents.filter(a => a.state === s).length, w = n('working'), need = n('needs');
  $('#summary').textContent = [w ? `${plural(w, 'agent')} working` : 'Nothing running right now', need && `${need} need${need === 1 ? 's' : ''} you`].filter(Boolean).join(', ');
  const today = new Date(data.now).setHours(0, 0, 0, 0), done = data.agents.filter(a => a.state === 'done' && a.lastAt >= today).length, u = data.usage;
  $('#sub').textContent = [`${done} finished today`, u && `${Math.round(u.percent)}% of this week's Grok Bot usage spent, resets ${new Date(u.resetAt).toLocaleDateString([], { weekday: 'long' })}`].filter(Boolean).join('. ') + '.';
  document.title = `${need ? `(${need}) ` : ''}${w} working · Agents`;
  paint($('#sources'), data.sources.map(s => `<span>${esc(s.name)}: ${s.at ? `${s.count} listed, data from ${data.now - s.at < MIN ? 'just now' : clock(s.at)}` : 'not found on this Mac'}</span>`).join(''));
  for (const b of document.querySelectorAll('[data-family]')) b.setAttribute('aria-pressed', b.dataset.family === ui.family);
}
function notice(text) { const a = $('#alert'); a.hidden = !text; if (a.textContent !== text) a.textContent = text || ''; }

const KIND = { prompt: 'Prompt', reply: 'Reply', handoff: 'Briefed another agent', ask: 'Asked you', error: 'Error', note: '' };
function long(key, label, text) {
  if (!text) return '';
  const big = text.length > 420 || text.split('\n').length > 7, open = ui.open.has(key);
  return `<h3>${label}</h3><div class="text${big && !open ? ' cut' : ''}">${md(text)}</div>${big ? `<button class="more" data-more="${key}">${open ? 'Show less' : 'Show all'}</button>` : ''}`;
}
function side() {
  const el = $('#detail'), a = detail;
  if (!a) { paint(el, '<p class="muted">Pick an agent to see its task, latest reply and every step it has taken.</p>'); return; }
  const kids = data.agents.filter(k => k.parentId === a.id), parent = data.agents.find(p => p.id === a.parentId);
  const fact = (k, v) => v ? `<dt>${k}</dt><dd>${v}</dd>` : '';
  const link = x => `<button class="linkish" data-id="${esc(x.id)}">${esc(x.name)}</button>`;
  const feed = a.feed.map(e => `<li><time>${e.ts ? clock(e.ts) : ''}</time><div class="body">${e.kind === 'tool'
    ? `<span class="tool">${esc(e.verb)} ${esc(e.text)}</span>${e.failed ? ' <span class="bad">Failed</span>' : ''}${e.code ? `<code>${esc(e.code)}</code>` : ''}`
    : `${KIND[e.kind] ? `<span class="who-said">${KIND[e.kind]}:</span> ` : ''}${md(e.text)}`}</div></li>`).join('');
  paint(el, `<div class="head"><div><div class="kind">${mark(a)}${esc(a.kind)}</div><h2>${esc(a.name)}</h2></div><button class="btn close" data-close>Close</button></div>
    <div class="status">${stateTag(a.state)}${a.note !== LABEL[a.state] ? `<span class="muted">${esc(a.note)}</span>` : ''}</div>
    <dl>${fact('Launched by', parent && link(parent))}${fact('Project', esc(a.project))}${fact('Branch', esc(a.branch))}${fact('Uncommitted', a.changed ? plural(a.changed, 'file') : '')}${fact('Folder', esc(a.folder))}${fact('Running in', esc(a.host))}${fact('Model', esc(a.model))}
      ${fact('Started', a.startedAt ? `${new Date(a.startedAt).toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${clock(a.startedAt)}` : '')}${fact('Last active', ago(a.lastAt))}
      ${fact('Steps', a.tools ? `${a.partial ? 'At least ' : ''}${a.tools.toLocaleString()}` : '')}${fact('Context', a.context ? short(a.context) + ' tokens' : '')}${fact('Written', a.out ? `${a.partial ? 'At least ' : ''}${short(a.out)} tokens` : '')}</dl>
    <div class="actions">${a.resume && a.state !== 'working' ? `<button class="btn" data-copy="${esc(a.resume)}">Copy resume command</button>` : ''}${a.url ? `<a class="btn" href="${esc(a.url)}" target="_blank" rel="noopener">Open in Grok Build web</a>` : ''}</div>
    ${kids.length ? `<h3>Claude workers it launched</h3><ul class="plain">${kids.map(k => `<li>${link(k)}${stateTag(k.state)}</li>`).join('')}</ul>` : ''}
    ${long('recap', 'Recap', a.recap?.text)}${long('reply', 'Latest reply', a.reply?.text)}${long('last', a.task ? 'Latest prompt' : 'You last asked', a.lastPrompt)}${long('task', 'Task', a.task)}${long('about', 'What this agent is for', a.about)}
    ${a.subs?.length ? `<h3>Sub-agents</h3><ul class="plain">${a.subs.map(s => `<li><span>${esc(s.name)}</span><span class="muted">${s.working ? 'Working' : ago(s.lastAt)}</span></li>`).join('')}</ul>` : ''}
    ${a.files?.length ? `<h3>Files it changed</h3><ul class="plain">${a.files.map(f => `<li title="${esc(f.path)}"><span>${esc(f.name)}</span><span class="muted">${ago(f.ts)}</span></li>`).join('')}</ul>` : ''}
    <h3>Activity</h3>${feed ? `<ol class="feed">${feed}</ol>` : `<p class="muted">${a.cloud ? 'This agent runs in the cloud, so its steps are not stored on this Mac. Status comes from the last time Grok Build checked.' : 'No steps are stored on this Mac for this agent.'}</p>`}`);
}

async function loadDetail() {
  const id = ui.picked; if (!id) { detail = null; side(); return; }
  const r = await fetch('/api/agent?id=' + encodeURIComponent(id));
  if (ui.picked !== id) return;
  detail = r.ok ? await r.json() : null; side();
}
function render() { head(); board(); }
async function tick() {
  if (document.hidden) return;
  try {
    const r = await fetch('/api/state'); if (!r.ok) throw new Error(r.status);
    const next = await r.json(); failures = 0;
    if (data && data.version !== next.version) { location.reload(); return; }
    data = next;
    if (!ui.picked && innerWidth > 1080) ui.picked = (data.agents.filter(a => a.state === 'working').sort((a, b) => b.lastAt - a.lastAt)[0] || data.agents[0])?.id;
    render(); await loadDetail();
    notice(data.errors.length ? `Could not read ${data.errors.map(e => `${e.name} (${e.message})`).join(', ')}. The rest is up to date.` : '');
  } catch (e) {
    if (e instanceof TypeError || /^\d+$/.test(e.message)) { if (++failures > 1) notice('The dashboard server is not answering. Open your editor or run start.sh, and this page will reconnect.'); } else throw e;
  }
}
function pick(id) {
  ui.picked = id; history.replaceState(null, '', '#' + encodeURIComponent(id)); ui.open.clear();
  document.body.classList.add('open'); render(); $('#detail').scrollTop = 0;
  loadDetail().then(() => { if (innerWidth <= 1080) $('#detail').focus(); });
}
document.addEventListener('click', async e => {
  const a = embedded && e.target.closest('a[href]'); if (a) { e.preventDefault(); toEditor({ open: a.href }); return; }
  const t = e.target.closest('[data-twist],[data-id],[data-family],[data-fold],[data-more],[data-copy],[data-close]'); if (!t) return;
  const d = t.dataset;
  if (d.twist) { ui.shut.has(d.twist) ? ui.shut.delete(d.twist) : ui.shut.add(d.twist); save(); board(); }
  else if (d.id) pick(d.id);
  else if (d.family) { ui.family = d.family; save(); render(); }
  else if ('fold' in d) { ui.older = !ui.older; board(); }
  else if (d.more) { ui.open.has(d.more) ? ui.open.delete(d.more) : ui.open.add(d.more); side(); }
  else if (d.copy) { const label = t.textContent; try { if (embedded) toEditor({ copy: d.copy }); else await navigator.clipboard.writeText(d.copy); t.textContent = 'Copied'; } catch { t.textContent = 'Copy failed'; } setTimeout(() => { t.textContent = label; }, 1500); }
  else if ('close' in d) document.body.classList.remove('open');
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') document.body.classList.remove('open'); });
$('#search').addEventListener('input', e => { ui.q = e.target.value.trim().toLowerCase(); board(); });
const tip = $('#tip');
document.addEventListener('pointermove', e => {
  const s = e.target.closest?.('[data-strip]'), a = s && data?.agents.find(x => x.id === s.dataset.strip);
  if (!a) { tip.hidden = true; return; }
  const box = s.getBoundingClientRect(), i = Math.min(71, Math.max(0, Math.floor((e.clientX - box.left) / box.width * 72)));
  const from = (Math.floor(data.now / data.bucketMs) - 71 + i) * data.bucketMs;
  tip.textContent = `${clock(from)} to ${clock(from + data.bucketMs)}: ${a.strip[i] ? plural(a.strip[i], 'action') : 'quiet'}`; tip.hidden = false;
  tip.style.left = Math.min(innerWidth - tip.offsetWidth - 8, Math.max(8, e.clientX - tip.offsetWidth / 2)) + 'px'; tip.style.top = box.top - tip.offsetHeight - 6 + 'px';
});
document.addEventListener('visibilitychange', tick);
(async function loop() { await tick().catch(console.error); setTimeout(loop, 3000); })();
