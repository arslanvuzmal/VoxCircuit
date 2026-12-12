import { NextRequest } from 'next/server';
import { z } from 'zod';
import { requireWorkspaceAccess } from '@/lib/auth/require-session';
import { addCaseNote } from '@/lib/support/service';
import { dataResponse, failureResponse, validationResponse } from '@/lib/support/http';

const NoteSchema = z.object({
  body: z.string().trim().min(1).max(20_000),
  visibility: z.enum(['INTERNAL', 'PUBLIC']).default('INTERNAL'),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const workspace = await requireWorkspaceAccess(req, undefined, 'cases:manage');
  if ('errorResponse' in workspace) return workspace.errorResponse;

  const parsed = NoteSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return validationResponse('Invalid note.');

  const result = await addCaseNote({
    workspaceId: workspace.workspaceId,
    actorId: workspace.userId,
    caseId: id,
    ...parsed.data,
  });
  return result.ok ? dataResponse(result.data, 201) : failureResponse(result);
}
