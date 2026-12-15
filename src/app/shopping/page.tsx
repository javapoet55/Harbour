import { Authed } from '@/components/authed';
import { ShoppingScreen } from '@/components/shopping-screen';

export default function ShoppingPage() {
  return (
    <Authed>
      <ShoppingScreen agentEnabled={process.env.NEXDO_SHOPPING_AGENT_ENABLED === "true"} />
    </Authed>
  );
}
