/**
 * Web addresses in a hosted terminal's output: an http(s) address is a link
 * that opens in the browser. The text is an agent's, so the address opened is
 * the one the parser reads, and a link that may not go where it looks is
 * asked about first (`WebTarget.why`).
 */

/** An http(s) address in a line of terminal text: `start` and `end` are indexes into the text (`end` is past the last character). */
export interface WebLink { start: number; end: number; url: string }

// An address ends at a blank, a quote, an angle bracket or the frame an agent draws (box drawing, blocks)
const ADDRESS = /(?<![A-Za-z0-9])https?:\/\/[^\s\u0000-\u001f\u007f<>"'`─-▟]+/gi;
// What ends a sentence or closes Markdown emphasis around an address, not the address
const TRAILING = '.,;:!?*_~…';
const CLOSERS: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

const count = (text: string, char: string) => text.split(char).length - 1;

/** The address without the punctuation after it: a closing bracket stays only when the address opened it. */
function trimmed(text: string): string {
  let end = text.length;
  for (;;) {
    const last = text[end - 1];
    if (TRAILING.includes(last)) { end--; continue; }
    const opener = CLOSERS[last];
    if (opener && count(text.slice(0, end), last) > count(text.slice(0, end), opener)) { end--; continue; }
    return text.slice(0, end);
  }
}

/** The http(s) addresses in a line of terminal text. Other schemes stay plain text. */
export function webLinks(text: string): WebLink[] {
  const found: WebLink[] = [];
  for (const m of text.matchAll(ADDRESS)) {
    const url = trimmed(m[0]);
    if (webTarget(url)) found.push({ start: m.index, end: m.index + url.length, url });
  }
  return found;
}

/** What a click on a web link opens: the address as the parser reads it, its host, and why to ask first (null: open it). */
export interface WebTarget { href: string; host: string; why: string | null }

/**
 * The target of a web link, or null when it is no http(s) address. `shown` is
 * the text the terminal shows for a link whose address is not on screen (an
 * OSC 8 hyperlink). A link is asked about when its text is not its address,
 * when it names a user before the host (`https://known.example@other.example`
 * goes to the second), and when its host is written outside ASCII, where one
 * letter can pass for another: the host is then shown as the browser reads it.
 */
export function webTarget(url: string, shown?: string): WebTarget | null {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' || !parsed.hostname) return null;
  let why: string | null = null;
  if (shown !== undefined && shown.trim() !== url) why = 'The terminal shows other text for this link than its address.';
  else if (parsed.username || parsed.password) why = 'This address names a user before the host. It goes to the host below, not to the name before the @.';
  else if (parsed.hostname.split('.').some(label => label.startsWith('xn--'))) why = 'The host of this address is written in letters outside ASCII, where one letter can pass for another. Below is the host as your browser reads it.';
  return { href: parsed.href, host: parsed.host, why };
}
