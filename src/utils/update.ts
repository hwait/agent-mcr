// Updating Agent MCR from within the app (MCR-401): when to ask Homebrew,
// and the runner question once per build. What is kept lives in
// localStorage, the window's own.
import { UPDATE_INSTALL, harnessApi, type Background, type UpdateCheck } from './harness';
import { between, compareVersions, parseChangelog, type Release } from './changelog';

/** `off` when the person turned the daily check off in Settings → About */
export const UPDATE_LOOK = 'mcr-update-look';
/** When Homebrew was last asked, in ms */
export const UPDATE_LAST = 'mcr-update-last';
/** The app build the runner question was last asked for */
export const RUNNER_ASKED = 'mcr-runner-asked';
/** The app version that last opened this window's storage: after an update, Live says what changed since */
export const LAST_VERSION = 'mcr-last-version';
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

/** The words for what Update now does, in the bar and in Settings → About */
export const updateCommand = (found: UpdateCheck) => `${found.via === 'brew' && found.install === 'agent-mcr-reinstall' ? 'brew reinstall' : 'brew upgrade'} --cask agent-mcr`;

/** Start the update's terminal in `home`; its id, for Live to show it. The window stays open (`UpdateRun` starts it again) */
export async function startUpdate(found: UpdateCheck, home: string): Promise<string> {
  const id = found.via === 'brew' ? found.install ?? UPDATE_INSTALL : UPDATE_INSTALL;
  const h = await harnessApi.install(id, home, 120, 32);
  // The Live list's bar offers it no more
  window.dispatchEvent(new CustomEvent(UPDATE_FOUND, { detail: null }));
  return h.id;
}

/**
 * The version to say what changed since, or null for nothing to say. An
 * older stored version: since it. None stored: an install that finished its
 * welcome card was updated from a build that kept none (0.3.2 and earlier),
 * so this version's own notes (`''`); a new install has nothing to catch up on.
 */
export function whatsNewSince(stored: string | null, running: string, welcome: 'shown' | 'done' | undefined): string | null {
  if (stored === null) return welcome === 'done' ? '' : null;
  return compareVersions(stored, running) < 0 ? stored : null;
}

/** The releases a newer version brings, from the tap's notes: after `running`, up to `latest` */
export function notesFor(found: UpdateCheck): Release[] {
  if (found.via !== 'brew' || !found.notes) return [];
  return between(parseChangelog(found.notes), found.running, found.latest);
}

/** Where a release's notes are read */
export const releaseUrl = (version: string) => `https://github.com/lambda-house/agent-mcr/releases/tag/v${encodeURIComponent(version)}`;
