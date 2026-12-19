import { Authed } from '@/components/authed';
import { VoiceDock } from '@/components/voice-dock';

export default function VoicePage() {
  return <Authed><div className="mx-auto max-w-4xl"><h1 className="mb-5 text-3xl font-semibold">Ask NexDo</h1><VoiceDock /></div></Authed>;
}
