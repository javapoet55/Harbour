import { enabled } from '@/server/execute-email/provider';
import { Authed } from '@/components/authed';
import { ExecutionCenter } from '@/components/execution-center';

export default function Page() {
  return (
    <Authed>
      <ExecutionCenter emailEnabled={enabled()} />
    </Authed>
  );
}
