// Updating Agent MCR from within the app (MCR-401): when to ask Homebrew,
// and the runner question once per build. What is kept lives in
// localStorage, the window's own.
import type { Background } from './harness';

/** `off` when the person turned the daily check off in Settings → About */
export const UPDATE_LOOK = 'mcr-update-look';
/** When Homebrew was last asked, in ms */
export const UPDATE_LAST = 'mcr-update-last';
/** The app build the runner question was last asked for */
export const RUNNER_ASKED = 'mcr-runner-asked';
/** Sent by Settings → About's Check now with what it found, for the Live list's bar */
export const UPDATE_FOUND = 'mcr-update-found';

export const DAY_MS = 24 * 60 * 60 * 1000;

/** Ask Homebrew now? Once a day at most, never while turned off */
export function dueForCheck(now: number, last: string | null, look: string | null): boolean {
  if (look === 'off') return false;
  const at = Number(last);
  return !last || !Number.isFinite(at) || now - at >= DAY_MS || now < at;
}

/** The key the runner question is asked once for: this app's version and program file */
export function buildKey(background: Background): string | null {
  return background.app ? `${background.app.version}/${background.app.build ?? ''}` : null;
}

/** The runner question is asked at the first open of a build whose runner is another's */
export function asksRunner(background: Background, asked: string | null): boolean {
  const runner = background.units.find(u => u.name === 'runner');
  const key = buildKey(background);
  return background.consent === 'allowed' && !!runner?.running && !!(runner.differs || runner.tooOld) && !!key && asked !== key;
}

/** Where a release's notes are read */
export const releaseUrl = (version: string) => `https://github.com/lambda-house/agent-mcr/releases/tag/v${encodeURIComponent(version)}`;
