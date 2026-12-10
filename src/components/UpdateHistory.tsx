import { useMemo } from 'react';
import { renderMarkdown } from '@lambda-house/reader';
import { openExternal } from '../utils/tauri';
import type { Release } from '../utils/changelog';

/**
 * Releases as the changelog has them, newest first, read only. The Markdown
 * goes through the reader's renderer (html off, URLs sanitised); a link
 * opens in the browser on a click, never in this window.
 */
export function UpdateHistory({ releases, running, label = 'Update history' }: { releases: Release[]; running?: string | null; label?: string }) {
  const html = useMemo(() => releases.map(r => ({ r, html: renderMarkdown(r.body).html })), [releases]);
  if (!releases.length) return <p className="hs-history-empty">Nothing to show.</p>;
  return <div className="hs-history" role="region" aria-label={label}
    onClick={e => {
      const a = (e.target as Element).closest?.('a[href]');
      if (!a) return;
      e.preventDefault();
      const href = a.getAttribute('href') ?? '';
      if (/^https?:\/\//i.test(href)) void openExternal(href).catch(() => {});
    }}>
    {html.map(({ r, html }) => <section key={r.version} className="hs-history-release" aria-label={`Agent MCR ${r.version}`}>
      <h4>Agent MCR {r.version}{r.date && <small> · {r.date}</small>}{running === r.version && <small className="hs-preview"> This version</small>}</h4>
      <div className="markdown-body" dangerouslySetInnerHTML={{ __html: html }}/>
    </section>)}
  </div>;
}
