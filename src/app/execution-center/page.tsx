import { Authed } from '@/components/authed';
import { ExecutionCenter } from '@/components/execution-center';

export default function Page() {
  return (
    <Authed>
      <ExecutionCenter />
    </Authed>
  );
}
