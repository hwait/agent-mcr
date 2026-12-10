// Feature channels (features.rs): the preset the person chose (Stable, Beta,
// Experimental) and the features that are not stable, each on or off. A flag
// decides what the app offers, never what the service allows.
import { invoke } from '@tauri-apps/api/core';
import { useEffect } from 'react';
import { create } from 'zustand';
import { HARNESS_PREFERENCES_CHANGED } from './harness';

export type Channel = 'stable' | 'beta' | 'alpha';

export const FEATURE = {
  supervision: 'supervision',
  planFirst: 'plan-first',
  memory: 'memory',
  slack: 'slack',
  localModel: 'local-model',
  codexHooks: 'codex-hooks',
  programStatus: 'program-status',
  outsideAgents: 'outside-agents',
  deliveringLead: 'delivering-lead',
} as const;
export type FeatureId = typeof FEATURE[keyof typeof FEATURE];

export interface FeatureState {
  id: FeatureId; channel: Channel; label: string; summary: string;
  on: boolean;
  /** Its own settings have it on: it stays on and cannot be switched off here */
  inUse: boolean;
  /** The person's own switch, when there is one */
  own: boolean | null;
}
export interface FeaturesStatus {
  preset: Channel;
  /** False: never chosen (an earlier install keeps what it had, or the welcome card is not answered yet) */
  chosen: boolean;
  features: FeatureState[];
  /** previews.json (MCR-251) says supervision is off */
  previewsSupervisionOff?: boolean;
}
export interface FeaturesChange { preset?: Channel; id?: FeatureId; on?: boolean; clear?: boolean }

export const FEATURES_CHANGED = 'features-changed';

export const CHANNEL_LABEL: Record<Channel, string> = { stable: 'Stable', beta: 'Beta', alpha: 'Experimental' };
export const PRESET_SUMMARY: Record<Channel, string> = {
  stable: 'What is ready for everyone: agent sessions, Live, Past, Changes, Documents, Usage and the tools sessions use to talk to each other.',
  beta: 'Also roles and supervision (Supervisor, Cockpit, executors) and plan first by default. Working, still being checked.',
  alpha: 'Also memory, Slack, the local model server, Codex hooks, program status queries, outside supervisors and delivering leads. Early: expect rough edges.',
};

export const featuresApi = {
  status: () => invoke<FeaturesStatus>('features_status'),
  set: async (change: FeaturesChange) => {
    const s = await invoke<FeaturesStatus>('features_set', { change });
    useFeatures.getState().loaded(s);
    // The start menu's roles depend on it: Live asks the harness status again
    window.dispatchEvent(new Event(FEATURES_CHANGED));
    window.dispatchEvent(new Event(HARNESS_PREFERENCES_CHANGED));
    return s;
  },
};

interface FeaturesStore {
  status: FeaturesStatus | null;
  loaded: (s: FeaturesStatus) => void;
  refresh: () => Promise<void>;
}

export const useFeatures = create<FeaturesStore>((set) => ({
  status: null,
  loaded: (status) => set({ status }),
  refresh: async () => {
    try { set({ status: await featuresApi.status() }); } catch { /* no backend (tests, a page without Tauri): unknown stays unknown */ }
  },
}));

/**
 * Whether a feature is on. Before the first answer it is what an install
 * that never chose has (the Beta preset), so nothing flickers away on an
 * earlier install; alpha features wait for the answer.
 */
export function featureOn(status: FeaturesStatus | null, id: FeatureId): boolean {
  const f = status?.features.find(x => x.id === id);
  if (f) return f.on;
  if (status) return true; // A stable feature, or one this build's backend does not know
  return id === FEATURE.supervision || id === FEATURE.planFirst;
}

let asked = false;
/** Whether a feature is on, kept fresh across the window */
export function useFeature(id: FeatureId): boolean {
  const status = useFeatures(s => s.status);
  useEffect(() => {
    if (!asked) { asked = true; void useFeatures.getState().refresh(); }
  }, []);
  return featureOn(status, id);
}

/**
 * An install from before channels that finished its welcome card: keep
 * what it had, written down once (owner's decision of 10 Dec 2026). Its
 * features in use stay on by themselves; delivering leads were offered.
 */
export async function keepEarlierInstall(status: FeaturesStatus, welcome: 'shown' | 'done' | undefined): Promise<FeaturesStatus | null> {
  if (status.chosen || welcome !== 'done') return null;
  await featuresApi.set({ preset: 'beta' });
  return featuresApi.set({ id: FEATURE.deliveringLead, on: true });
}
