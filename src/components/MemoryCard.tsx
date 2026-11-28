import { Button } from '@lambda-house/ui';
import { useStore } from '../store';
import { connectMemory, disconnectMemory, useMemoryStatus } from '../memoryConnection';
import { NAME_HINT, useNameField } from './MemoryConnection';

/**
 * "Connect team memory" at the top of the Live list (MCR-196), while memory
 * is not connected and the person has not said "Not now". It shares the
 * status and the poll with Settings, and asks for the name the client
 * registers under, as Settings does: only a service that suggests one takes
 * it. Signing in asks in a native dialog first, as in Settings.
 */
export function MemoryCard() {
  const { status, busy, error } = useMemoryStatus();
  const dismissed = useStore(s => s.liveList.memoryCardDismissed);
  const setLiveList = useStore(s => s.setLiveList);
  const name = useNameField(status);
  // Nothing while the service cannot be asked, once connected, or after "Not now"
  if (!status || status.state === 'connected' || dismissed) return null;
  const connecting = status.state === 'connecting';
  const signedOut = status.state === 'signed_out';
  return <div className="hs-gate hs-memory-card" role="region" aria-label="Team memory">
    <strong>{signedOut ? 'Sign in to team memory again' : 'Connect team memory'}</strong>
    <p>{signedOut
      ? 'The sign-in to the memory your agents share is no longer valid. Until you sign in again, sessions are told that memory is not available.'
      : 'Your agent sessions can share one memory with your team: what they learn, decide and claim. Sign in with GitHub; if your GitHub team is bound to an organisation there, signing in joins you to it.'}</p>
    {connecting
      ? <>
        <p role="status">Waiting for the sign-in in your browser. It is given up after five minutes.</p>
        <div className="hs-memory-card-actions">
          <Button size="sm" disabled={busy} onClick={() => void disconnectMemory()}>Cancel sign-in</Button>
        </div>
      </>
      : <>
        {name.asked && <label className="hs-memory-card-name">
          <span>Your name there</span>
          <input type="text" className="hs-memory-name" maxLength={40} value={name.value} disabled={busy} onChange={e => name.set(e.target.value)}/>
          <small>{NAME_HINT}</small>
        </label>}
        <div className="hs-memory-card-actions">
          <Button variant="primary" size="sm" disabled={busy} onClick={() => void connectMemory(name.chosen)}>{signedOut ? 'Sign in again…' : 'Sign in with GitHub…'}</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => setLiveList(prefs => ({ ...prefs, memoryCardDismissed: true }))}>Not now</Button>
        </div>
      </>}
    {error && <div className="hs-error" role="alert">{error}</div>}
  </div>;
}
