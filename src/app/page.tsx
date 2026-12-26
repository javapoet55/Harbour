import { LiveBrief } from '@/components/live-brief';
import { Authed } from '@/components/authed';
import { ExecutionCenter } from '@/components/execution-center';
import { TodayBoard } from '@/components/today-board';

export default function HomePage() {
  return (
    <Authed>
      <ExecutionCenter compact />
      <LiveBrief />
      <TodayBoard />
    </Authed>
  );
}
