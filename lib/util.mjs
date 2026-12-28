import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const HOME = os.homedir();
// Everything this app writes, plus your own icons if you add any, stays in this folder.
export const DATA = path.join(HOME, '.agent-dashboard');
export const MIN = 60e3, HOUR = 3600e3, DAY = 86400e3;
export const BUCKET = 5 * MIN, BUCKETS = 72; // six hours of five-minute slots

// Agents sometimes type keys into commands. Never pass those on to the page.
const SECRETS = [
  /\b(sk|pk|rk|xai|ghp|gho|github_pat|shpat|shpss|xox[abprs]|EAA|AKIA|AIza)[-_A-Za-z0-9]{14,}/g,
  /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{5,}/g,
  /(Bearer\s+)[\w.~+/=-]{12,}/gi,
  /((?:api[_-]?key|token|secret|password|passwd|authorization)["']?\s*[=:]\s*["']?)[^\s"'&]{8,}/gi,
];
export function mask(s) {
  s = String(s ?? '');
  for (const re of SECRETS) s = s.replace(re, (m, p) => (/^(Bearer|api|token|secret|pass|auth)/i.test(m) ? p : '') + '[hidden]');
  return s;
}
export const clip = (s, n = 200) => {
  s = mask(s).trim();
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
};
// One plain line: agents write Markdown, which reads as noise in a list.
export const oneLine = (s, n = 160) => clip(String(s ?? '').replace(/!?\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*|__|`+|^\s*(#+|[-*>])\s+/gm, '').replace(/\s+/g, ' '), n);
export const readJson = (p, d = null) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return d; } };
export const stat = p => { try { return fs.statSync(p); } catch { return null; } };
export const ls = p => { try { return fs.readdirSync(p); } catch { return []; } };
export const tilde = p => (p || '').replace(HOME, '~');

export function strip(counts, now) {
  const last = Math.floor(now / BUCKET), out = new Array(BUCKETS).fill(0);
  for (const [k, n] of counts) { const i = BUCKETS - 1 - (last - k); if (i >= 0 && i < BUCKETS) out[i] += n; }
  return out;
}
export const bump = (m, ts, n = 1) => { if (ts) { const k = Math.floor(ts / BUCKET); m.set(k, (m.get(k) || 0) + n); } };

// Which project and branch a folder belongs to, read from .git without running git.
export function repoOf(cwd) {
  let dir = cwd;
  while (dir && dir !== '/' && dir !== HOME) {
    const g = path.join(dir, '.git'), s = stat(g);
    if (s) {
      let gitDir = g, project = path.basename(dir);
      try {
        if (s.isFile()) {
          gitDir = path.resolve(dir, fs.readFileSync(g, 'utf8').replace('gitdir:', '').trim());
          const m = gitDir.match(/^(.*)\/\.git\/worktrees\//);
          if (m) project = path.basename(m[1]);
        }
        const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
        return { root: dir, project, branch: head.startsWith('ref:') ? head.replace('ref: refs/heads/', '') : head.slice(0, 7), worktree: s.isFile() };
      } catch { return { root: dir, project, branch: null, worktree: false }; }
    }
    dir = path.dirname(dir);
  }
  return null;
}
