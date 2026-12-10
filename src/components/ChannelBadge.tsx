import { CHANNEL_LABEL, type Channel } from '../utils/features';

const TITLE: Record<Channel, string> = {
  stable: 'Stable',
  beta: 'Beta: working, still being checked',
  alpha: 'Experimental: early, expect rough edges',
};

/** A feature's or an agent's channel, beside its name. Stable shows nothing unless `always` */
export function ChannelBadge({ channel, always = false }: { channel: Channel | null | undefined; always?: boolean }) {
  if (!channel || (channel === 'stable' && !always)) return null;
  return <small className={`hs-preview hs-channel-${channel}`} title={TITLE[channel]}>{CHANNEL_LABEL[channel]}</small>;
}
