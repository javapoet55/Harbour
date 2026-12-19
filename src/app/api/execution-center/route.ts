import { requireUser } from '@/server/auth';
import { jsonError } from '@/lib/http';
import { executionPage, pageQuery } from '@/server/execution-center';

export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'private, no-store' };
  try {
    const user = await requireUser();
    const query = pageQuery.safeParse(
      Object.fromEntries(new URL(request.url).searchParams),
    );
    if (!query.success)
      return Response.json(
        { error: 'Invalid execution history query.' },
        { status: 400, headers },
      );
    return Response.json(await executionPage(user.id, query.data), { headers });
  } catch (err) {
    const response = jsonError(err);
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  }
}
