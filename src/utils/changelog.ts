// The update history (CHANGELOG.md), bundled into the app: Settings → About
// shows it, and Live says what changed after an update. A newer version's
// notes come from the Homebrew tap's copy (update.rs), read the same way.
import bundled from '../../CHANGELOG.md?raw';

export interface Release {
  version: string;
  /** As the heading gives it, e.g. 2026-12-09; empty when it gives none */
  date: string;
  /** The section's Markdown below its heading */
  body: string;
}

const HEADING = /^## Agent MCR (\d+(?:\.\d+)*)(?: \(([^)]*)\))?\s*$/;

/** Each `## Agent MCR x.y.z (date)` section, newest first as the file has them */
export function parseChangelog(text: string): Release[] {
  const out: Release[] = [];
  let current: { version: string; date: string; lines: string[] } | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = HEADING.exec(line);
    if (m) {
      if (current) out.push({ version: current.version, date: current.date, body: current.lines.join('\n').trim() });
      current = { version: m[1], date: m[2] ?? '', lines: [] };
    } else if (current) {
      // A level-2 heading that is no release ends the section
      if (/^## /.test(line)) { out.push({ version: current.version, date: current.date, body: current.lines.join('\n').trim() }); current = null; }
      else current.lines.push(line);
    }
  }
  if (current) out.push({ version: current.version, date: current.date, body: current.lines.join('\n').trim() });
  return out;
}

/** Compares dotted version numbers: negative when a is older */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(n => parseInt(n, 10) || 0);
  const pb = b.split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** The releases after `from` up to and including `to`, newest first */
export function between(releases: Release[], from: string, to: string): Release[] {
  return releases.filter(r => compareVersions(r.version, from) > 0 && compareVersions(r.version, to) <= 0);
}

/** The history this build was made with */
export const history: Release[] = parseChangelog(bundled);
