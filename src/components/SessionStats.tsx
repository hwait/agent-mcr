import { useEffect, useRef, useState } from 'react';
import { cacheState, compact, contextWindow, isIndexedAgent, sessionApi, usageSource, type Session, type Usage } from '../utils/sessions';
import { harnessApi, runningFor, type AppCounters, type Hosted } from '../utils/harness';
import { attachCounts, attachLine, attachTitle, type AttachCount } from '../utils/attachCount';
import { estimatedCost } from '../utils/sessionCost';
import { keepSame } from '@lambda-house/ui';

const err = (e: unknown) => e instanceof Error ? e.message : String(e);
const size = (bytes: number) => bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`;
const percent = (part: number, whole: number) => whole > 0 ? `${Math.round(100 * part / whole)}%` : '';
const UNINDEXED_NAME: Record<string, string> = { antigravity: 'Antigravity', pi: 'Pi' };

function modelSummary(name: string, m: Usage): string {
  const cached = m.cacheWrite > 0 ? `${compact(m.cached)} cached, ${compact(m.cacheWrite)} written` : `${compact(m.cached)} cached`;
  const reasoning = m.reasoning > 0 ? ` (${compact(m.reasoning)} reasoning)` : '';
  return `${name}: ${compact(m.input)} in (${cached}) · ${compact(m.output)} out${reasoning}`;
}

/** Tools by what they returned, largest first; ties by calls. */
export function toolRows(s: Session): { name: string; calls: number; bytes: number }[] {
  const bytes = s.context?.toolBytes ?? {};
  return [...new Set([...Object.keys(s.tools), ...Object.keys(bytes)])]
    .map(name => ({ name, calls: s.tools[name] ?? 0, bytes: bytes[name] ?? 0 }))
    .sort((a, b) => b.bytes - a.bytes || b.calls - a.calls);
}

const sameCount = (a: AttachCount | null, b: AttachCount | null) =>
  a === b || (!!a && !!b && (Object.keys(a) as (keyof AttachCount)[]).every(k => a[k] === b[k]));

/**
 * The debug lines of MCR-155: what this session's last terminal attach got
 * (`utils/attachCount.ts`), and the app process's own counts. Numbers only,
 * read in this window; nothing is sent anywhere. The app's counts are read
 * only while `active`: the Live view shown and the pane body on screen.
 */
export function TerminalCounts({ id, active }: { id: string; active: boolean }) {
  const [count, setCount] = useState<AttachCount | null>(() => attachCounts.get(id));
  const [app, setApp] = useState<AppCounters | null>(null);
  // The last answer as text: an equal one sets nothing
  const shown = useRef('');
  useEffect(() => {
    const read = () => { const next = attachCounts.get(id); setCount(held => sameCount(held, next) ? held : next); };
    read();
    return attachCounts.subscribe(read);
  }, [id]);
  useEffect(() => {
    if (!active) return;
    let live = true;
    const load = () => {
      if (document.hidden) return;
      harnessApi.appCounters().then(c => {
        const text = JSON.stringify(c);
        if (!live || text === shown.current) return;
        shown.current = text;
        setApp(c);
      }).catch(() => {});
    };
    load();
    const timer = setInterval(load, 10_000);
    return () => { live = false; clearInterval(timer); };
  }, [active]);
  return <section className="hs-stats-debug">
    <h4 title="What the terminal got when this pane last attached in this window: fresh (the whole scrollback), since (only what it missed) or fell back (the runner no longer held where it left off), and the replay bytes before live output">Terminal attach</h4>
    <p className="hs-stats-note" title={count ? attachTitle(count) : undefined}>{count ? `#${count.n} · ${attachLine(count)}` : 'Not attached in this window yet.'}</p>
    {app && <dl>
      <dt title="Live list polls of this app: the full list sent, and its bytes">Live list, full</dt><dd>{app.liveList.full} · {size(app.liveList.fullBytes)}</dd>
      <dt title="Live list polls answered unchanged">unchanged</dt><dd>{app.liveList.unchanged}</dd>
      <dt title="Terminal attaches of this app, all sessions: fresh, since, fell back">Attaches</dt><dd>{app.attach.fresh} · {app.attach.since} · {app.attach.fellBack}</dd>
    </dl>}
  </section>;
}

/**
 * What the selected session spent and what fills its context, read from its
 * transcript (OpenCode's: its session database) by the Sessions index (so it needs the Sessions grant and is one
 * model response behind). Tool output is shown in bytes: transcripts record
 * no tokens per tool.
 */
export default function SessionStats({ session, active, onScreen = true }: {
  session: Hosted; active: boolean;
  /** The pane body is on screen with some size (review 18379): the app's counts are read only then */
  onScreen?: boolean;
}) {
  const provider = session.harness?.profile || session.meta.profile || '';
  const id = session.harness?.agentSession || '';
  const [stats, setStats] = useState<Session | null>(null);
  const [note, setNote] = useState('');
  const [allTools, setAllTools] = useState(false);

  useEffect(() => {
    setStats(null); setNote(''); setAllTools(false);
    if (!active || !id || !isIndexedAgent(provider)) return;
    let live = true;
    const load = () => sessionApi.stats(provider, id)
      .then(s => { if (live) { setStats(held => keepSame(held, s)); setNote(''); } })
      .catch(e => { if (live) setNote(err(e)); });
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 10_000);
    return () => { live = false; clearInterval(timer); };
  }, [active, provider, id]);

  const body = () => {
    if (provider === 'shell' || !provider) return <p className="hs-stats-note">A shell has no usage to show.</p>;
    if (!isIndexedAgent(provider)) {
      return <p className="hs-stats-note">Usage is not read for {UNINDEXED_NAME[provider] ?? (session.meta.label || provider)} sessions yet.</p>;
    }
    if (!id) return <p className="hs-stats-note">No conversation yet: figures appear after the first reply.</p>;
    if (!stats) {
      if (note.includes('Enable session access')) return <p className="hs-stats-note">Usage is read from {usageSource(provider)}. Turn on session access in the History view to see it.</p>;
      return <p className="hs-stats-note">{note && !note.includes('Not indexed') ? note : `Reading ${usageSource(provider).replace("the session's ", 'the ')}…`}</p>;
    }
    const c = stats.context ?? { now: 0, first: 0, peak: 0, window: 0, compactions: 0, toolBytes: {}, skills: {} };
    const u = stats.usage;
    const tools = toolRows(stats);
    const visibleTools = allTools ? tools : tools.slice(0, 14);
    const most = Math.max(1, ...tools.map(t => t.bytes));
    const skills = Object.entries(c.skills).sort((a, b) => b[1] - a[1]);
    const models = Object.entries(stats.models)
      .filter(([name]) => name)
      .sort((a, b) => (b[1].input + b[1].output) - (a[1].input + a[1].output));
    const cost = estimatedCost(stats);
    const limit = contextWindow(stats);
    const scale = limit?.size || c.peak;
    const now = Date.now();
    const cache = cacheState(stats, now);
    const effort = stats.effort || '';
    const events = stats.eventCount > 0 ? stats.eventCount.toLocaleString() : '';
    const started = stats.started ? new Date(stats.started).toLocaleString() : '';
    const updated = stats.updated ? new Date(stats.updated).toLocaleString() : '';
    const tickets = stats.tickets?.length ? stats.tickets.join(', ') : '';
    const memoryRefs = stats.memoryRefs?.length ? String(stats.memoryRefs.length) : '';
    const hasDetails = Boolean(effort || events || started || updated || tickets || memoryRefs);
    return <>
      <section>
        <h4>Context</h4>
        <p className="hs-stats-big">{compact(c.now)}<small title={limit?.assumed ? 'Claude Code does not record the context limit: 200K is assumed, 1M once the session has held more than 200K' : undefined}>{limit ? ` of ${limit.assumed ? '~' : ''}${compact(limit.size)} · ${percent(c.now, limit.size)}` : ' tokens now'}</small></p>
        {scale > 0 && <div className="hs-stats-bar" role="img" aria-label={limit ? `${percent(c.now, limit.size)} of the context window` : `${percent(c.now, c.peak)} of this session's peak`}><span style={{ width: `${Math.min(100, 100 * c.now / scale)}%` }}/></div>}
        <dl>
          <dt title="Input of the first reply: instructions, tool definitions and skill listings, before any work">At start</dt><dd>{compact(c.first)}</dd>
          <dt>Peak</dt><dd>{compact(c.peak)}</dd>
          <dt>Compactions</dt><dd>{c.compactions}</dd>
        </dl>
      </section>
      {cache && <section className={cache.warm ? 'hs-cache-warm' : cache.assumed ? undefined : 'hs-cache-cold'}>
        <h4 title="The prompt cache keeps the context ready between requests. Read from it, input costs about a tenth; once it has expired, the next request writes the whole context again (1.25× the input price for a 5-minute cache, 2× for a 1-hour one).">Cache</h4>
        <p className="hs-stats-big">{cache.warm ? (cache.assumed ? 'Probably warm' : 'Warm') : cache.assumed ? 'Unknown' : 'Cold'}<small>{cache.warm ? ` · ${cache.assumed ? '~' : ''}${runningFor(now, cache.until)} left` : cache.assumed ? ` · last request ${runningFor(c.cacheAt ?? cache.until, now)} ago` : ` · for ${runningFor(cache.until, now)}`}</small></p>
        <p className="hs-stats-note">{cache.assumed
          ? 'Codex records no cache lifetime. A request within an hour of the last one is usually still served from the cache; after hours of pause it is often gone.'
          : cache.warm
            ? `A message before ${new Date(cache.until).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} reads the context from the cache.`
            : `Waking it up writes about ${compact(c.now)} tokens to the cache again.`}</p>
        <dl>
          <dt>Lifetime</dt><dd>{cache.assumed ? '~' : ''}{cache.ttl >= 3600 ? `${cache.ttl / 3600} h` : `${cache.ttl / 60} min`}{cache.assumed ? ', assumed' : ''}</dd>
          <dt title={cache.assumed
            ? 'Responses that came over 5 minutes after the one before and were mostly not served from the cache'
            : 'Requests sent after the cache had expired: a prompt after a long pause, or a tool that ran longer than the cache lives'}>Cold wakeups</dt><dd>{c.coldWakeups ?? 0}</dd>
          {(c.coldWakeups ?? 0) > 0 && <><dt title="Input of those requests that was not read from the cache">read uncached</dt><dd>{compact(c.coldTokens ?? 0)}{u.input ? ` · ${percent(c.coldTokens ?? 0, u.input)}` : ''}</dd></>}
        </dl>
      </section>}
      <section>
        <h4>Tokens{stats.usageKnown ? '' : ' (not recorded)'}</h4>
        <dl>
          <dt>Input</dt><dd>{compact(u.input)}</dd>
          <dt title="Part of the input served from the prompt cache">from cache</dt><dd>{compact(u.cached)}{u.input ? ` · ${percent(u.cached, u.input)}` : ''}</dd>
          {u.cacheWrite > 0 && <><dt>cache written</dt><dd>{compact(u.cacheWrite)}</dd></>}
          <dt>Output</dt><dd>{compact(u.output)}</dd>
          {u.reasoning > 0 && <><dt title="Part of the output">reasoning</dt><dd>{compact(u.reasoning)}</dd></>}
          {cost !== null && <><dt title="Estimated at standard API rates across compactions; not a subscription bill">Estimated cost</dt><dd>≈ ${cost.toFixed(2)}</dd></>}
        </dl>
        {models.length > 0 ? <dl>{models.map(([name, m]) => {
          const tip = modelSummary(name, m);
          return <span key={name} className="hs-stats-row"><dt title={tip}>{name}</dt><dd title={tip}>{compact(m.input + m.output)}</dd></span>;
        })}</dl> : stats.model ? <dl><span className="hs-stats-row"><dt>Model</dt><dd title={stats.model}>{stats.model}</dd></span></dl> : null}
      </section>
      <section>
        <h4 title="Calls, and the size of what each tool returned into the context. Bytes, not tokens: transcripts record no tokens per tool.">Tools · calls · returned</h4>
        {tools.length === 0 ? <p className="hs-stats-note">No tool calls yet.</p> : <ul>
          {visibleTools.map(t => <li key={t.name} title={`${t.name}: ${t.calls} calls, ${size(t.bytes)} returned`}>
            <span className="hs-stats-name">{t.name}</span><span>{t.calls}</span><span>{size(t.bytes)}</span>
            <i style={{ width: `${100 * t.bytes / most}%` }}/>
          </li>)}
          {tools.length > 14 && <li className="hs-stats-more">
            <button type="button" className="hs-stats-toggle" onClick={() => setAllTools(v => !v)}>
              {allTools ? 'Show fewer tools' : `Show all ${tools.length} tools (${tools.length - 14} more)`}
            </button>
          </li>}
        </ul>}
      </section>
      {skills.length > 0 && <section>
        <h4 title="Skills the agent invoked; whether they did their job is not recorded">Skills invoked</h4>
        <ul>{skills.map(([name, n]) => <li key={name} title={`${name}: ${n}`}><span className="hs-stats-name">{name}</span><span>{n}</span></li>)}</ul>
      </section>}
      {hasDetails && <section>
        <h4>Session</h4>
        <dl>
          {effort && <><dt>Effort</dt><dd>{effort}</dd></>}
          {events && <><dt>Events</dt><dd>{events}</dd></>}
          {started && <><dt>Started</dt><dd title={started}>{started}</dd></>}
          {updated && <><dt>Updated</dt><dd title={updated}>{updated}</dd></>}
          {tickets && <><dt>Tickets</dt><dd title={tickets}>{tickets}</dd></>}
          {memoryRefs && <><dt title={stats.memoryRefs.join('\n')}>Memory refs</dt><dd title={stats.memoryRefs.join('\n')}>{memoryRefs}</dd></>}
        </dl>
      </section>}
      <p className="hs-stats-note">{provider === 'opencode' ? "From OpenCode's session database" : 'From the transcript'}, as of the last reply.</p>
    </>;
  };

  return <aside className="hs-stats" aria-label="Session usage">{body()}<TerminalCounts id={session.id} active={active && onScreen}/></aside>;
}
