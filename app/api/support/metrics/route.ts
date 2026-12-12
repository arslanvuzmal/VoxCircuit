import { NextRequest } from 'next/server';
import { z } from 'zod';
import { requireWorkspaceAccess } from '@/lib/auth/require-session';
import { getSupportMetrics } from '@/lib/support/service';
import { dataResponse, validationResponse } from '@/lib/support/http';

const QuerySchema = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) });

export async function GET(req: NextRequest) {
  const workspace = await requireWorkspaceAccess(req, undefined, 'analytics:view');
  if ('errorResponse' in workspace) return workspace.errorResponse;

  const query = QuerySchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!query.success) return validationResponse('days must be between 1 and 365.');
  const now = new Date();
  const since = new Date(now.getTime() - query.data.days * 86_400_000);
  const metrics = await getSupportMetrics(workspace.workspaceId, since, now);
  return dataResponse({ windowDays: query.data.days, ...metrics });
}
