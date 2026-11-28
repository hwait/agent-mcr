import { useState } from 'react';
import { Notice, SettingRow } from '@lambda-house/ui';
import { canUnlockStore, memoryStateLine, secretStoreName, vaultApi, type MemoryStatus } from '../utils/harness';
import { PLATFORM } from '../utils/platform';
import { connectMemory, disconnectMemory, useMemoryStatus } from '../memoryConnection';
import '../styles/harness.css';

/** What the name field says of the name: the memory service cleans it, so it is not repeated here. */
export const NAME_HINT = 'Registered as “Agent MCR (your name)”. The memory service records it as the author of what your agents write and the holder of the work they claim. It is a label you choose, not a proof of who you are.';

/** The person's part of the client name, while it can be chosen: only a service that suggests one takes it (MCR-196). */
export function useNameField(status: MemoryStatus | null) {
  const [edited, setEdited] = useState<string | null>(null);
  const asked = status?.suggestedName !== undefined;
  const value = edited ?? status?.suggestedName ?? '';
  return { asked, value, set: setEdited, chosen: asked ? value : undefined };
}

/** Settings: the memory server's connection (D16). Connecting and disconnecting ask in a native dialog. */
export default function MemoryConnection() {
  const { status, busy, error } = useMemoryStatus({ look: true });
  const name = useNameField(status);
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState('');
  /** The problem the keyring was unlocked for: a later one offers the unlock again */
  const [unlockedFor, setUnlockedFor] = useState<number | null>(null);
  // The keyring asks for its password itself; the problem stays until a call reads the sign-in again
  const unlock = async (problemAt: number) => {
    setUnlocking(true); setUnlockError('');
    try { await vaultApi.unlock(); setUnlockedFor(problemAt); }
    catch (e) { setUnlockError(String(e)); }
    finally { setUnlocking(false); }
  };

  const off = !status || status.state === 'disconnected' || status.state === 'signed_out';
  const connecting = status?.state === 'connecting';
  const connected = status?.state === 'connected';
  const locked = canUnlockStore(PLATFORM) && status?.problem?.kind === 'vault_unavailable' ? status.problem : null;
  const unlocked = !!locked && locked.at === unlockedFor;
  const waiting = busy || unlocking;
  const shownError = error || unlockError;
  return <div className="settings-section">
    <div className="settings-section-head">
      <h3>Memory for agents <small className="hs-preview">Preview</small></h3>
      <p className="settings-section-description">One shared memory for every agent session Agent MCR starts. You sign in once; the sign-in stays in {secretStoreName(PLATFORM)} and Agent MCR gives it to no agent.</p>
    </div>
    {shownError && <p role="alert">{shownError}</p>}
    {status && <div className="settings-card">
      <SettingRow label="Connection" description={unlocked ? <span role="status">{memoryStateLine(status, true)}</span> : memoryStateLine(status)} control={
        off
          ? <button type="button" disabled={waiting} onClick={() => void connectMemory(name.chosen)}>{status.state === 'signed_out' ? 'Sign in again…' : 'Connect…'}</button>
          : <button type="button" disabled={waiting} onClick={() => void disconnectMemory()}>{connecting ? 'Cancel sign-in' : 'Disconnect…'}</button>
      }/>
      {off && name.asked && <SettingRow label="Your name there" description={NAME_HINT} control={
        <input type="text" className="hs-memory-name" aria-label="Your name on the memory service" maxLength={40} value={name.value} disabled={waiting} onChange={e => name.set(e.target.value)}/>
      }/>}
      {connected && status.clientName && <SettingRow label="Name on the memory service" description={status.clientName === 'Agent MCR'
        ? 'Agent MCR, the name of a connection made before names were asked. Disconnect and connect again to register under a name of your own.'
        : `${status.clientName}: the author of what your agents write there. Disconnect and connect again to change it.`} control={null}/>}
      {status.problem && <SettingRow label="Last problem" description={`${status.problem.text} (${new Date(status.problem.at).toLocaleString()})`} control={
        locked && !unlocked ? <button type="button" disabled={waiting} onClick={() => void unlock(locked.at)}>Unlock keyring…</button> : null
      }/>}
    </div>}
    {connected && status.defaultMemoryMissing && <Notice tone="warn" title="No default memory">
      The organisation has no memory class {status.defaultMemory} that this sign-in reaches. Agents&apos; calls that name no memory are refused; calls that name another memory work. An owner of the organisation creates the class {status.defaultMemory} in the memory console. Agent MCR looks again when this page is opened.
    </Notice>}
  </div>;
}
