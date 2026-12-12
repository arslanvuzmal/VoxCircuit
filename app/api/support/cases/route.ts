import { NextRequest } from 'next/server';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/lib/database';
import { requireWorkspaceAccess } from '@/lib/auth/require-session';
import { CASE_STATUSES } from '@/lib/support/lifecycle';
import { CASE_PRIORITIES } from '@/lib/support/sla';
import { createCase } from '@/lib/support/service';
import { dataResponse, failureResponse, validationResponse } from '@/lib/support/http';

const CreateCaseSchema = z
  .object({
    subject: z.string().trim().min(3).max(300).optional(),
    description: z.string().trim().max(10_000).optional(),
    priority: z.enum(CASE_PRIORITIES).optional(),
    tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
    channel: z.string().trim().max(40).optional(),
    contactId: z.string().min(1).optional(),
    conversationId: z.string().min(1).optional(),
    customerTier: z.string().trim().max(40).optional(),
  })
  .refine(v => v.subject || v.conversationId, {
    message: 'Provide a subject or a conversationId.',
  });

const ListSchema = z.object({
  status: z.enum(CASE_STATUSES).optional(),
  priority: z.enum(CASE_PRIORITIES).optional(),
  queueId: z.string().min(1).optional(),
  assigneeId: z.string().min(1).optional(),
  open: z.enum(['true', 'false']).optional(),
});

export async function GET(req: NextRequest) {
  const workspace = await requireWorkspaceAccess(req, undefined, 'cases:view');
  if ('errorResponse' in workspace) return workspace.errorResponse;

  const params = ListSchema.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!params.success) return validationResponse('Invalid case filters.');
  const f = params.data;
  const where: Prisma.SupportCaseWhereInput = { workspaceId: workspace.workspaceId };
  if (f.status) where.status = f.status;
  else if (f.open === 'true') where.status = { notIn: ['RESOLVED', 'CLOSED'] };
  if (f.priority) where.priority = f.priority;
  if (f.queueId) where.queueId = f.queueId;
  if (f.assigneeId) where.assigneeId = f.assigneeId;

  const cases = await prisma.supportCase.findMany({
    where,
    select: {
      id: true,
      reference: true,
      subject: true,
      status: true,
      priority: true,
      channel: true,
      tags: true,
      queueId: true,
      assigneeId: true,
      firstResponseDueAt: true,
      resolutionDueAt: true,
      firstResponseBreachedAt: true,
      resolutionBreachedAt: true,
      createdAt: true,
      updatedAt: true,
    },
    orderBy: [{ priority: 'asc' }, { resolutionDueAt: 'asc' }, { createdAt: 'asc' }],
    take: 200,
  });
  return dataResponse(cases);
}

export async function POST(req: NextRequest) {
  const workspace = await requireWorkspaceAccess(req, undefined, 'cases:manage');
  if ('errorResponse' in workspace) return workspace.errorResponse;

  const parsed = CreateCaseSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return validationResponse('Invalid case.');

  const result = await createCase({
    ...parsed.data,
    workspaceId: workspace.workspaceId,
    actorId: workspace.userId,
  });
  return result.ok ? dataResponse(result.data, 201) : failureResponse(result);
}
