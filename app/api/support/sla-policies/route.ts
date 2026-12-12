import { NextRequest } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/lib/database';
import { requireWorkspaceAccess } from '@/lib/auth/require-session';
import { assertTimeZone } from '@/lib/support/business-hours';
import { businessHoursSchema } from '@/lib/support/service';
import { CASE_PRIORITIES } from '@/lib/support/sla';
import { dataResponse, validationResponse } from '@/lib/support/http';

const PolicySchema = z.object({
  name: z.string().trim().min(2).max(80),
  priority: z.enum(CASE_PRIORITIES),
  firstResponseMinutes: z
    .number()
    .int()
    .min(1)
    .max(60 * 24 * 30),
  resolutionMinutes: z
    .number()
    .int()
    .min(1)
    .max(60 * 24 * 90),
  atRiskPercent: z.number().int().min(1).max(99).default(80),
  timeZone: z.string().min(1).max(64),
  businessHours: businessHoursSchema,
  holidays: z
    .array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/))
    .max(366)
    .default([]),
});

export async function GET(req: NextRequest) {
  const workspace = await requireWorkspaceAccess(req, undefined, 'cases:view');
  if ('errorResponse' in workspace) return workspace.errorResponse;
  const policies = await prisma.slaPolicy.findMany({
    where: { workspaceId: workspace.workspaceId },
    orderBy: [{ priority: 'asc' }, { createdAt: 'asc' }],
  });
  return dataResponse(policies);
}

export async function POST(req: NextRequest) {
  const workspace = await requireWorkspaceAccess(req, undefined, 'support:configure');
  if ('errorResponse' in workspace) return workspace.errorResponse;

  const parsed = PolicySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return validationResponse('Invalid SLA policy.');
  const policy = parsed.data;
  if (policy.resolutionMinutes < policy.firstResponseMinutes) {
    return validationResponse('Resolution time must be at least the first-response time.');
  }
  try {
    assertTimeZone(policy.timeZone);
  } catch {
    return validationResponse('Unknown time zone.');
  }

  const created = await prisma.$transaction(async tx => {
    // one active policy per priority: the new policy replaces the previous one
    await tx.slaPolicy.updateMany({
      where: { workspaceId: workspace.workspaceId, priority: policy.priority, active: true },
      data: { active: false },
    });
    const row = await tx.slaPolicy.create({
      data: { ...policy, workspaceId: workspace.workspaceId, active: true },
    });
    await tx.auditLog.create({
      data: {
        workspaceId: workspace.workspaceId,
        userId: workspace.userId,
        action: 'SLA_POLICY_ACTIVATED',
        entityType: 'SLA_POLICY',
        entityId: row.id,
        newData: { priority: row.priority, name: row.name },
      },
    });
    return row;
  });
  return dataResponse(created, 201);
}
