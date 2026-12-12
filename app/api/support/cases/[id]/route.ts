import { NextRequest } from 'next/server';
import { z } from 'zod';
import { requireWorkspaceAccess } from '@/lib/auth/require-session';
import { CASE_STATUSES } from '@/lib/support/lifecycle';
import { assignCase, getCase, recordCsat, transitionCase } from '@/lib/support/service';
import { dataResponse, failureResponse, validationResponse } from '@/lib/support/http';

type Params = { params: Promise<{ id: string }> };

const ActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('transition'), status: z.enum(CASE_STATUSES) }),
  z.object({ action: z.literal('assign'), assigneeId: z.string().min(1) }),
  z.object({
    action: z.literal('csat'),
    score: z.number().int().min(1).max(5),
    comment: z.string().trim().max(2000).optional(),
  }),
]);

export async function GET(req: NextRequest, { params }: Params) {
  const { id } = await params;
  const workspace = await requireWorkspaceAccess(req, undefined, 'cases:view');
  if ('errorResponse' in workspace) return workspace.errorResponse;

  const result = await getCase(workspace.workspaceId, id);
  return result.ok ? dataResponse(result.data) : failureResponse(result);
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const { id } = await params;
  const workspace = await requireWorkspaceAccess(req, undefined, 'cases:manage');
  if ('errorResponse' in workspace) return workspace.errorResponse;

  const parsed = ActionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return validationResponse('Invalid case action.');
  const body = parsed.data;
  const base = { workspaceId: workspace.workspaceId, actorId: workspace.userId, caseId: id };

  const result =
    body.action === 'transition'
      ? await transitionCase({ ...base, to: body.status })
      : body.action === 'assign'
        ? await assignCase({ ...base, assigneeId: body.assigneeId })
        : await recordCsat({ ...base, score: body.score, comment: body.comment });
  return result.ok ? dataResponse(result.data) : failureResponse(result);
}
