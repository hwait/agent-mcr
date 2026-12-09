import type { Hosted } from '../utils/harness';

/** The strip over the terminal of Agent MCR's own update (MCR-401): what it does, and how it ended */
export function UpdateRun({ session }: { session: Hosted }) {
  const exit = session.exit;
  const line = !exit
    ? 'Updating Agent MCR through Homebrew. Its output is below; when it is done, Agent MCR opens again.'
    : exit.code === 0 && !exit.signal
      ? 'The update finished. If this is still the earlier version, quit Agent MCR and open it again.'
      : `The update ended ${exit.signal ? `with ${exit.signal}` : `with code ${exit.code}`}. The terminal below shows why; Agent MCR was left as it was.`;
  return <div className="hs-install hs-install-run-strip" role="status" aria-label="Update Agent MCR"><p>{line}</p></div>;
}
