import { expect,it,vi } from 'vitest';
const auth=vi.hoisted(()=>vi.fn());
const report=vi.hoisted(()=>vi.fn());
vi.mock('@/server/admin-auth',()=>({requireAdmin:auth}));
vi.mock('@/server/listen-cost-report',()=>({listenCostReport:report}));
import {GET} from './route';
it('requires admin authentication before accessing podcast costs',async()=>{
 auth.mockRejectedValueOnce(new Error('UNAUTHENTICATED'));
 expect((await GET(new Request('https://example.test/api/admin/listen-costs?from=2020-01-01&to=2020-01-01'))).status).toBe(401);
 expect(report).not.toHaveBeenCalled();
});
it('validates date bounds and returns private no-store results',async()=>{
 auth.mockResolvedValue({id:'admin'});report.mockResolvedValue({rows:[]});
 expect((await GET(new Request('https://example.test/api/admin/listen-costs?from=bad&to=bad'))).status).toBe(400);
 const r=await GET(new Request('https://example.test/api/admin/listen-costs?from=2020-01-01&to=2020-01-01'));
 expect(r.status).toBe(200);expect(r.headers.get('cache-control')).toBe('private, no-store');
 expect(report).toHaveBeenCalledWith(new Date('2020-01-01T00:00:00.000Z'),new Date('2020-01-01T23:59:59.999Z'));
});
