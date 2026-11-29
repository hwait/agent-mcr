import { create } from 'zustand';
import { useStore } from '../store';
import { useSessionsView } from '../sessionsView';
import { harnessApi } from './harness';
import { isTauri } from './tauri';
import { documentWindowPath } from './documentWindow';

/**
 * The banner hold as the page knows it (MCR-180; banner.rs is the hold).
 *
 * The app's native side issues a token at a click on a banner and keeps it
 * until the operator's own input. What leaves on the operator's behalf is
 * decided there, at the exits (`harness_ack`, `terminal_input`): the page
 * holds nothing back for safety. It only chooses what to show and where the
 * keyboard goes:
 * - a held click about a session shows Sessions → Live, and Live opens the
 *   session from a list answer stamped with that click (LiveWorkspace);
 * - while the hold stands no terminal takes the keyboard: a focus into one is
 *   turned away, and one that had it when the page heard of the click loses it;
 * - the operator's own key or mouse button ends that at once, the same
 *   physical event that ended the native hold (a scroll ends nothing: momentum
 *   after an earlier scroll and fingers resting on a trackpad come as scrolls);
 * - a refusal that starts with "Held:" is taken quietly where the page sent on
 *   its own (`isHeldRefusal`), and shown where the operator asked; so is a
 *   refused reply or report the terminal made (`madeByTerminal`): nobody typed
 *   it, so it is no lost input;
 * - while it stands, xterm gets no wheel that it would turn into keys or a
 *   report (TerminalPane): after a scroll the app refuses keys too.
 */
export type BannerSnapshot = { at: number; held: boolean; session: string | null };

export const BANNER_EVENT = 'harness-banner';

export const useBannerHold = create<BannerSnapshot>(() => ({ at: 0, held: false, session: null }));

const isSnapshot = (value: unknown): value is BannerSnapshot => {
  const s = value as BannerSnapshot | null;
  return !!s && typeof s === 'object' && typeof s.at === 'number' && typeof s.held === 'boolean' && (s.session === null || typeof s.session === 'string');
};

const inTerminal = (node: EventTarget | null): node is HTMLElement => node instanceof HTMLElement && !!node.closest('.hs-terminal');

/**
 * Take the app's word on the hold when it is newer than the one held. The
 * events come in the order they were sent, and the first read's reply may
 * come after a newer event: an older word never undoes a newer one.
 */
export function applyBanner(next: unknown): boolean {
  if (!isSnapshot(next) || next.at <= useBannerHold.getState().at) return false;
  useBannerHold.setState({ at: next.at, held: next.held, session: next.held ? next.session : null });
  if (next.held) {
    // A terminal that had the keyboard when the click came gives it up
    if (inTerminal(document.activeElement)) document.activeElement.blur();
    if (next.session) {
      useStore.getState().setSurface('sessions');
      useSessionsView.getState().show('live');
    }
  }
  return true;
}

const said = (error: unknown) => String(error instanceof Error ? error.message : error);

/** Whether an error is the app's refusal while a banner's hold stands. */
export function isHeldRefusal(error: unknown): boolean {
  return said(error).startsWith('Held:');
}

/** Whether an error is either of the hold's refusals: the one above, or keys before a click (banner.rs `CLICK_FIRST`). */
export function isBannerRefusal(error: unknown): boolean {
  return isHeldRefusal(error) || said(error).startsWith('Click into the terminal to type there:');
}

/**
 * Whether terminal input is something the terminal made, not the operator's
 * typing: one escape sequence (CSI or SS3: a reply to the agent's question, a
 * report, the arrows xterm makes of a wheel) that no key press sent. A key
 * press is told by xterm's `onKey` just before its data (`keyed`); a paste or
 * a composed text is never one bare sequence.
 */
export function madeByTerminal(data: string, keyed: boolean): boolean {
  return !keyed && /^\x1b(\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]|O[\x40-\x7e])$/.test(data);
}

/** A focus into a terminal while the hold stands: turned away before xterm hears of it. */
function refuseFocus(e: FocusEvent) {
  if (!useBannerHold.getState().held || !inTerminal(e.target)) return;
  e.stopImmediatePropagation();
  e.target.blur();
}

/** The operator's own key or mouse button: the keyboard is theirs to place again. */
function operatorActed(e: Event) {
  if (!e.isTrusted || !useBannerHold.getState().held) return;
  useBannerHold.setState({ held: false, session: null });
}

const ACTS = ['pointerdown', 'keydown'] as const;

/** In the main window: hear the hold, read it once (a click that launched the app came first), keep terminals' keyboard. */
export function installBannerHold(): () => void {
  if (!isTauri() || documentWindowPath) return () => {};
  document.addEventListener('focus', refuseFocus, true);
  for (const type of ACTS) window.addEventListener(type, operatorActed, true);
  let gone = false;
  let unlisten: (() => void) | undefined;
  import('@tauri-apps/api/event')
    .then(({ listen }) => listen(BANNER_EVENT, event => { applyBanner(event.payload); }))
    .then(stop => {
      if (gone) { stop(); return; }
      unlisten = stop;
      return harnessApi.banner().then(applyBanner);
    })
    .catch(error => console.error('Failed to listen for banner clicks:', error));
  return () => {
    gone = true;
    unlisten?.();
    document.removeEventListener('focus', refuseFocus, true);
    for (const type of ACTS) window.removeEventListener(type, operatorActed, true);
  };
}
