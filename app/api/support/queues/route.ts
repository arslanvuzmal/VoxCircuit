import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/database';
import { requireWorkspaceAccess } from '@/lib/auth/require-session';
import { dataResponse, validationResponse } from '@/lib/support/http';

const QueueSchema = z.object({
  name: z.string().trim().min(2).max(80),
  skills: z.array(z.string().trim().toLowerCase().min(1).max(40)).max(30).default([]),
  isDefault: z.boolean().default(false),
});

export async function GET(req: NextRequest) {
  const workspace = await requireWorkspaceAccess(req, undefined, 'cases:view');
  if ('errorResponse' in workspace) return workspace.errorResponse;
  const queues = await prisma.supportQueue.findMany({
    where: { workspaceId: workspace.workspaceId },
    orderBy: { name: 'asc' },
  });
  return dataResponse(queues);
}

export async function POST(req: NextRequest) {
  const workspace = await requireWorkspaceAccess(req, undefined, 'support:configure');
  if ('errorResponse' in workspace) return workspace.errorResponse;

  const parsed = QueueSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return validationResponse('Invalid queue.');
  const existing = await prisma.supportQueue.findFirst({
    where: { workspaceId: workspace.workspaceId, name: parsed.data.name },
    select: { id: true },
  });
  if (existing) return validationResponse('A queue with this name already exists.');

  const queue = await prisma.$transaction(async tx => {
    if (parsed.data.isDefault) {
      await tx.supportQueue.updateMany({
        where: { workspaceId: workspace.workspaceId, isDefault: true },
        data: { isDefault: false },
      });
    }
    return tx.supportQueue.create({
      data: { ...parsed.data, workspaceId: workspace.workspaceId },
    });
  });
  return dataResponse(queue, 201);
}
