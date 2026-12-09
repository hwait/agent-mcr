import React, { useEffect, useState } from 'react';
import { Info, Server, Terminal, Users } from 'lucide-react';
import { Button, SettingRow } from '@lambda-house/ui';
import { SettingsSection, pluginsTab, type SettingsTab } from '@lambda-house/workbench';
import { getAppVersion } from '../utils/tauri';
import { harnessApi } from '../utils/harness';
import { UPDATE_FOUND, UPDATE_LAST, UPDATE_LOOK } from '../utils/update';
import { pluginRegistry } from '../plugins';
import HarnessSettingsSection from './HarnessSettingsSection';
import LocalModelServerSettings from './LocalModelServer';
import RolesSettings from './RolesSettings';

// Agent MCR's own tabs in the workbench's Settings dialog: about, the
// harnesses, the roles, the local model server, the plugins to switch. The reader, the journal, the workbench
// and Agent MCR's plugins bring theirs.

const About: React.FC = () => {
  const [version, setVersion] = useState<string | null>(null);
  const [look, setLook] = useState(() => localStorage.getItem(UPDATE_LOOK) !== 'off');
  const [checking, setChecking] = useState(false);
  const [said, setSaid] = useState('');
  useEffect(() => { getAppVersion().then(setVersion).catch(() => {}); }, []);
  const check = () => {
    setChecking(true); setSaid('');
    harnessApi.updateCheck().then(found => {
      localStorage.setItem(UPDATE_LAST, String(Date.now()));
      if (found.via === null) setSaid('Homebrew did not install this copy of Agent MCR, so it is not updated from here: download a new version from the releases page.');
      else if (!found.newer) setSaid(`Agent MCR ${found.running} is the newest Homebrew has (${found.latest}).${found.updateFailed ? ` Homebrew could not update every tap: ${found.updateFailed}` : ''}`);
      else { setSaid(`Agent MCR ${found.latest} is out: the Live list offers it.`); window.dispatchEvent(new CustomEvent(UPDATE_FOUND, { detail: found })); }
    }).catch(e => setSaid(String(e))).finally(() => setChecking(false));
  };
  return (
    <SettingsSection title="About">
      <div className="settings-card">
        <SettingRow
          label="Version"
          description={version ? `Agent MCR ${version}.` : ''}
          control={null}
        />
        <SettingRow
          label="Look for updates"
          description={<>Once a day Agent MCR asks Homebrew whether a newer version is out, and offers it at the top of the Live list. Homebrew makes the request; the app sends nothing itself. Updating runs <code>brew upgrade --cask agent-mcr</code> on your click, and only for a copy Homebrew installed.{said ? <><br/>{said}</> : null}</>}
          control={<span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
            <Button size="sm" disabled={checking} onClick={check}>{checking ? 'Checking…' : 'Check now'}</Button>
            <input type="checkbox" aria-label="Look for updates" checked={look} onChange={e => { setLook(e.target.checked); localStorage.setItem(UPDATE_LOOK, e.target.checked ? 'on' : 'off'); }}/>
          </span>}
        />
      </div>
    </SettingsSection>
  );
};

export function appSettingsTabs(): SettingsTab[] {
  return [
    { id: 'about', label: 'About', icon: <Info size={15} />, group: 'Application', order: 90, render: () => <About /> },
    { id: 'harnesses', label: 'Harnesses', icon: <Terminal size={15} />, group: 'Workspace & Agent', order: 70, render: () => <HarnessSettingsSection /> },
    { id: 'roles', label: 'Roles', icon: <Users size={15} />, group: 'Workspace & Agent', order: 71, render: () => <RolesSettings /> },
    { id: 'local-model', label: 'Local model server', icon: <Server size={15} />, group: 'Workspace & Agent', order: 72, render: () => <LocalModelServerSettings /> },
    pluginsTab(pluginRegistry.workbench, <>Plugins are auto-discovered from <code>src/plugins/*/index.ts(x)</code>.</>),
  ];
}
