import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@lambda-house/ui';
import { SESSIONS_MOVED, UPDATE_INSTALL, harnessApi, type UpdateCheck } from '../utils/harness';
import { RUNNER_ASKED, UPDATE_FOUND, UPDATE_LAST, UPDATE_LOOK, asksRunner, buildKey, dueForCheck, releaseUrl } from '../utils/update';
import { runnerLine } from './Background';
import { openExternal } from '../utils/tauri';

const err = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The top of the Live list after and before an update (MCR-401; the owner's
 * decisions of 9 Dec 2026). A newer Agent MCR from Homebrew: Update… asks
 * once more, then runs the fixed update line in a terminal here and closes
 * the window, which Homebrew's `open` starts again. A runner of another build:
 * asked once per app build through the native restart dialog; Later leaves
 * its line here with the same button.
 */
export default function UpdateBar({ home, ready }: { home: string | undefined; ready: boolean }) {
  const [found, setFound] = useState<UpdateCheck | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [later, setLater] = useState(false);
  const [runner, setRunner] = useState<{ text: string; button: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const began = useRef(false);

  const readRunner = useCallback(async () => {
    const bg = await harnessApi.background();
    const unit = bg.units.find(u => u.name === 'runner');
    setRunner(unit ? runnerLine(unit, bg.sessions, bg.app?.version) : null);
    return bg;
  }, []);

  const restart = useCallback(() => {
    setBusy(true); setError('');
    harnessApi.restartRunner().then(done => {
      if (!done) return;
      window.dispatchEvent(new CustomEvent(SESSIONS_MOVED, { detail: done.moved }));
      return readRunner();
    }).catch(e => setError(err(e))).finally(() => setBusy(false));
  }, [readRunner]);

  useEffect(() => {
    if (!ready || began.current) return;
    began.current = true;
    void Promise.resolve().then(readRunner).then(bg => {
      // Once per build: the native dialog says who continues and who ends
      if (asksRunner(bg, localStorage.getItem(RUNNER_ASKED))) {
        localStorage.setItem(RUNNER_ASKED, buildKey(bg) ?? '');
        restart();
      }
    }).catch(() => {});
    if (dueForCheck(Date.now(), localStorage.getItem(UPDATE_LAST), localStorage.getItem(UPDATE_LOOK))) {
      // Quiet when it fails: About's Check now says why. Only an answer with
      // nothing newer waits a day: a pending update is offered at each open
      Promise.resolve().then(() => harnessApi.updateCheck()).then(found => {
        if (!(found.via === 'brew' && found.newer)) localStorage.setItem(UPDATE_LAST, String(Date.now()));
        setFound(found);
      }).catch(() => {});
    }
  }, [ready, readRunner, restart]);

  useEffect(() => {
    const on = (e: Event) => { setFound((e as CustomEvent<UpdateCheck>).detail); setLater(false); };
    window.addEventListener(UPDATE_FOUND, on);
    return () => window.removeEventListener(UPDATE_FOUND, on);
  }, []);

  const update = async () => {
    if (!home) { setError('Agent MCR does not know your home folder, where the update runs.'); return; }
    setBusy(true); setError('');
    try {
      await harnessApi.install(UPDATE_INSTALL, home, 120, 32);
      await harnessApi.updateQuit();
    } catch (e) { setError(err(e)); setBusy(false); }
  };

  const offer = found?.via === 'brew' && found.newer && !later ? found : null;
  if (!offer && !runner && !error) return null;
  return <div className="hs-update-bars">
    {offer && <div className="hs-update" role="status" aria-label="Update">
      {confirming
        ? <span>Updating closes this window. Homebrew runs <code>brew upgrade --cask agent-mcr</code> in a terminal here, then opens Agent MCR again. Sessions keep running.</span>
        : <span>Agent MCR {offer.latest} is out; this is {offer.running}. <a href={releaseUrl(offer.latest)} onClick={e => { e.preventDefault(); void openExternal(releaseUrl(offer.latest)).catch(() => {}); }}>What's new</a></span>}
      <span className="hs-update-go">
        {confirming
          ? <><Button variant="primary" size="sm" disabled={busy} onClick={() => void update()}>{busy ? 'Starting…' : 'Update now'}</Button>
              <Button size="sm" disabled={busy} onClick={() => setConfirming(false)}>Cancel</Button></>
          : <><Button variant="primary" size="sm" onClick={() => setConfirming(true)}>Update…</Button>
              <Button size="sm" onClick={() => setLater(true)}>Later</Button></>}
      </span>
    </div>}
    {runner && <div className="hs-update" role="status" aria-label="Runner">
      <span>{runner.text}</span>
      <span className="hs-update-go"><Button size="sm" disabled={busy} onClick={restart}>{runner.button}</Button></span>
    </div>}
    {error && <div className="hs-error" role="alert">{error}</div>}
  </div>;
}
