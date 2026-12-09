import { useEffect, useRef, useState } from 'react';
import { harnessApi, type Hosted } from '../utils/harness';

/**
 * The strip over the terminal of Agent MCR's own update (MCR-401): what it
 * does and how it ended. When it ended well and Homebrew replaced the app's
 * program file, the window starts again on the new one, once; Homebrew's
 * `open` at the end of the line starts it if the cask had quit it.
 */
export function UpdateRun({ session }: { session: Hosted }) {
  const exit = session.exit;
  const succeeded = !!exit && exit.code === 0 && !exit.signal;
  const [restarting, setRestarting] = useState(false);
  const asked = useRef(false);
  useEffect(() => {
    if (!succeeded || asked.current) return;
    asked.current = true;
    void Promise.resolve().then(() => harnessApi.updateReplaced()).then(replaced => {
      if (!replaced) return;
      setRestarting(true);
      return harnessApi.updateRestart();
    }).catch(() => setRestarting(false));
  }, [succeeded]);
  const line = !exit
    ? 'Updating Agent MCR through Homebrew. Its output is below: answer it there if it asks. Agent MCR starts again when the new version is installed.'
    : restarting
      ? 'The new version is installed. Agent MCR starts again…'
      : succeeded
        ? 'The update finished.'
        : `The update ended ${exit.signal ? `with ${exit.signal}` : `with code ${exit.code}`}. The terminal below shows why; Agent MCR was left as it was.`;
  return <div className="hs-install hs-install-run-strip" role="status" aria-label="Update Agent MCR"><p>{line}</p></div>;
}
