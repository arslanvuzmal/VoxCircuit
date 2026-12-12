import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/database';
import { alwaysOpenCalendar, assertTimeZone, type BusinessCalendar } from './business-hours';
import { isOpenStatus, planTransition, type CaseStatus } from './lifecycle';
import { computeSupportMetrics, type SupportMetrics } from './metrics';
import {
  computeSlaTargets,
  escalatedPriority,
  evaluateCaseSla,
  type CasePriority,
  type CaseSlaStatus,
  type SlaPolicyInput,
} from './sla';
import { derivePriority, pickAssignee, routeToQueue, type TriageSignals } from './triage';

/**
 * Tenant-scoped support case operations. Every function takes the workspace
 * resolved from the caller's session; record IDs supplied by a client are
 * always re-checked against that workspace before anything is read or written.
 */

export type ServiceFailure = {
  ok: false;
  code: 'NOT_FOUND' | 'CONFLICT' | 'INVALID_TRANSITION' | 'VALIDATION_FAILED';
  message: string;
};
export type ServiceResult<T> = { ok: true; data: T } | ServiceFailure;

const fail = (code: ServiceFailure['code'], message: string): ServiceFailure => ({
  ok: false,
  code,
  message,
});

const windowSchema = z.object({
  start: z.string().regex(/^\d{2}:\d{2}$/),
  end: z.string().regex(/^\d{2}:\d{2}$/),
});
export const businessHoursSchema = z.record(
  z.enum(['0', '1', '2', '3', '4', '5', '6']),
  z.array(windowSchema)
);

type PolicyRow = {
  firstResponseMinutes: number;
  resolutionMinutes: number;
  atRiskPercent: number;
  timeZone: string;
  businessHours: Prisma.JsonValue;
  holidays: string[];
};

/** Calendar for an SLA policy row. Cases without a policy run on a 24/7 UTC clock. */
export function policyInput(policy: PolicyRow | null): SlaPolicyInput | null {
  if (!policy) return null;
  const hours = businessHoursSchema.parse(policy.businessHours);
  assertTimeZone(policy.timeZone);
  const calendar: BusinessCalendar = {
    timeZone: policy.timeZone,
    weekly: Object.fromEntries(Object.entries(hours).map(([d, w]) => [Number(d), w])),
    holidays: policy.holidays,
  };
  return {
    firstResponseMinutes: policy.firstResponseMinutes,
    resolutionMinutes: policy.resolutionMinutes,
    atRiskPercent: policy.atRiskPercent,
    calendar,
  };
}

function newReference(now: Date): string {
  const day = now.toISOString().slice(0, 10).replace(/-/g, '');
  return `CS-${day}-${randomBytes(3).toString('hex').toUpperCase()}`;
}

async function activePolicy(workspaceId: string, priority: CasePriority) {
  return prisma.slaPolicy.findFirst({
    where: { workspaceId, priority, active: true },
    orderBy: { createdAt: 'asc' },
  });
}

export interface CreateCaseInput {
  workspaceId: string;
  actorId: string | null;
  subject?: string;
  description?: string;
  priority?: CasePriority;
  tags?: string[];
  channel?: string;
  contactId?: string;
  conversationId?: string;
  customerTier?: string;
  now?: Date;
}

export async function createCase(
  input: CreateCaseInput
): Promise<ServiceResult<{ id: string; reference: string }>> {
  const now = input.now ?? new Date();
  const { workspaceId } = input;
  let contactId = input.contactId ?? null;
  let channel = input.channel ?? null;
  const signals: TriageSignals = {
    text: [input.subject, input.description].filter(Boolean).join(' '),
    customerTier: input.customerTier,
  };
  let subject = input.subject?.trim();

  if (input.conversationId) {
    const conversation = await prisma.conversation.findFirst({
      where: { id: input.conversationId, workspaceId },
      select: {
        id: true,
        contactId: true,
        channel: true,
        intent: true,
        topic: true,
        urgency: true,
        sentiment: true,
        summary: true,
      },
    });
    if (!conversation) return fail('NOT_FOUND', 'Conversation was not found.');
    const existing = await prisma.supportCase.findFirst({
      where: {
        workspaceId,
        conversationId: conversation.id,
        status: { notIn: ['RESOLVED', 'CLOSED'] },
      },
      select: { id: true, reference: true },
    });
    if (existing) {
      return fail('CONFLICT', `Conversation already has open case ${existing.reference}.`);
    }
    contactId = contactId ?? conversation.contactId;
    channel = channel ?? conversation.channel;
    Object.assign(signals, {
      intent: conversation.intent,
      topic: conversation.topic,
      urgency: conversation.urgency,
      sentiment: conversation.sentiment,
      text: [signals.text, conversation.summary].filter(Boolean).join(' '),
    });
    subject =
      subject || conversation.topic || conversation.intent || 'Customer conversation follow-up';
  }

  if (!subject) return fail('VALIDATION_FAILED', 'A subject or a conversation is required.');

  if (contactId) {
    const contact = await prisma.contact.findFirst({
      where: { id: contactId, workspaceId },
      select: { id: true },
    });
    if (!contact) return fail('NOT_FOUND', 'Contact was not found.');
  }

  const triage = input.priority
    ? { priority: input.priority, reasons: ['set by agent'] }
    : derivePriority(signals);
  const tags = [...new Set((input.tags ?? []).map(t => t.trim().toLowerCase()).filter(Boolean))];
  const queues = await prisma.supportQueue.findMany({
    where: { workspaceId },
    select: { id: true, name: true, skills: true, isDefault: true },
  });
  const routing = routeToQueue(queues, tags, signals);
  const policy = await activePolicy(workspaceId, triage.priority);
  const sla = policyInput(policy);
  const targets = sla ? computeSlaTargets(now, sla) : null;

  const created = await prisma.$transaction(async tx => {
    const row = await tx.supportCase.create({
      data: {
        workspaceId,
        reference: newReference(now),
        subject: subject!.slice(0, 300),
        description: input.description ?? null,
        status: 'NEW',
        priority: triage.priority,
        priorityReasons: triage.reasons,
        channel,
        tags,
        contactId,
        conversationId: input.conversationId ?? null,
        queueId: routing.queueId,
        routingReason: routing.reason,
        slaPolicyId: policy?.id ?? null,
        firstResponseDueAt: targets?.firstResponseDueAt ?? null,
        resolutionDueAt: targets?.resolutionDueAt ?? null,
        createdById: input.actorId,
        createdAt: now,
      },
      select: { id: true, reference: true },
    });
    await tx.auditLog.create({
      data: {
        workspaceId,
        userId: input.actorId,
        action: 'CASE_CREATED',
        entityType: 'SUPPORT_CASE',
        entityId: row.id,
        newData: {
          priority: triage.priority,
          priorityReasons: triage.reasons,
          queueId: routing.queueId,
          routingReason: routing.reason,
          slaPolicyId: policy?.id ?? null,
        },
      },
    });
    return row;
  });
  return { ok: true, data: created };
}

async function loadCase(workspaceId: string, caseId: string) {
  return prisma.supportCase.findFirst({
    where: { id: caseId, workspaceId },
    include: { slaPolicy: true },
  });
}

export async function transitionCase(input: {
  workspaceId: string;
  actorId: string;
  caseId: string;
  to: CaseStatus;
  now?: Date;
}): Promise<ServiceResult<{ id: string; status: CaseStatus }>> {
  const now = input.now ?? new Date();
  const current = await loadCase(input.workspaceId, input.caseId);
  if (!current) return fail('NOT_FOUND', 'Case was not found.');

  const sla = policyInput(current.slaPolicy);
  const calendar = sla?.calendar ?? alwaysOpenCalendar();
  const reopenDue =
    sla && input.to === 'OPEN' && !isOpenStatus(current.status)
      ? computeSlaTargets(now, sla).resolutionDueAt
      : undefined;
  const plan = planTransition(current, input.to, now, calendar, reopenDue);
  if (!plan.ok) return fail(plan.code, plan.message);

  const updated = await prisma.$transaction(async tx => {
    // compare-and-set on the status read above: a concurrent change loses cleanly
    const result = await tx.supportCase.updateMany({
      where: { id: current.id, workspaceId: input.workspaceId, status: current.status },
      data: plan.patch,
    });
    if (result.count !== 1) return false;
    await tx.auditLog.create({
      data: {
        workspaceId: input.workspaceId,
        userId: input.actorId,
        action: plan.event,
        entityType: 'SUPPORT_CASE',
        entityId: current.id,
        previousData: { status: current.status },
        newData: { status: input.to },
      },
    });
    return true;
  });
  if (!updated) return fail('CONFLICT', 'Case changed while this update was in progress.');
  return { ok: true, data: { id: current.id, status: input.to } };
}

export async function addCaseNote(input: {
  workspaceId: string;
  actorId: string;
  caseId: string;
  body: string;
  visibility: 'INTERNAL' | 'PUBLIC';
  now?: Date;
}): Promise<ServiceResult<{ id: string; firstResponseRecorded: boolean }>> {
  const now = input.now ?? new Date();
  const body = input.body.trim();
  if (!body) return fail('VALIDATION_FAILED', 'Note text is required.');
  const current = await prisma.supportCase.findFirst({
    where: { id: input.caseId, workspaceId: input.workspaceId },
    select: { id: true, status: true, firstRespondedAt: true },
  });
  if (!current) return fail('NOT_FOUND', 'Case was not found.');

  return prisma.$transaction(async tx => {
    const note = await tx.caseNote.create({
      data: {
        workspaceId: input.workspaceId,
        caseId: current.id,
        authorId: input.actorId,
        visibility: input.visibility,
        body,
        createdAt: now,
      },
      select: { id: true },
    });
    let firstResponseRecorded = false;
    if (input.visibility === 'PUBLIC' && !current.firstRespondedAt) {
      const result = await tx.supportCase.updateMany({
        where: { id: current.id, workspaceId: input.workspaceId, firstRespondedAt: null },
        data: {
          firstRespondedAt: now,
          ...(current.status === 'NEW' ? { status: 'OPEN' as const } : {}),
        },
      });
      firstResponseRecorded = result.count === 1;
    }
    await tx.auditLog.create({
      data: {
        workspaceId: input.workspaceId,
        userId: input.actorId,
        action: input.visibility === 'PUBLIC' ? 'CASE_REPLY_ADDED' : 'CASE_NOTE_ADDED',
        entityType: 'SUPPORT_CASE',
        entityId: current.id,
        metadata: { noteId: note.id, firstResponseRecorded },
      },
    });
    return { ok: true as const, data: { id: note.id, firstResponseRecorded } };
  });
}

const AGENT_ROLES = ['OWNER', 'ADMIN', 'OPERATOR'] as const;

export async function assignCase(input: {
  workspaceId: string;
  actorId: string;
  caseId: string;
  /** A workspace member's user ID, or "auto" for the least-loaded agent. */
  assigneeId: string;
  maxOpenCasesPerAgent?: number;
}): Promise<ServiceResult<{ id: string; assigneeId: string }>> {
  const current = await prisma.supportCase.findFirst({
    where: { id: input.caseId, workspaceId: input.workspaceId },
    select: { id: true, assigneeId: true, status: true },
  });
  if (!current) return fail('NOT_FOUND', 'Case was not found.');
  if (!isOpenStatus(current.status)) return fail('CONFLICT', 'Only open cases can be assigned.');

  let assigneeId = input.assigneeId;
  if (assigneeId === 'auto') {
    const members = await prisma.workspaceMember.findMany({
      where: { workspaceId: input.workspaceId, role: { in: [...AGENT_ROLES] } },
      select: { userId: true },
    });
    const loads = await prisma.supportCase.groupBy({
      by: ['assigneeId'],
      where: {
        workspaceId: input.workspaceId,
        status: { notIn: ['RESOLVED', 'CLOSED'] },
        assigneeId: { in: members.map(m => m.userId) },
      },
      _count: { _all: true },
    });
    const counts = new Map(loads.map(l => [l.assigneeId, l._count._all]));
    const picked = pickAssignee(
      members.map(m => ({
        userId: m.userId,
        openCases: counts.get(m.userId) ?? 0,
        available: true,
      })),
      input.maxOpenCasesPerAgent
    );
    if (!picked) return fail('CONFLICT', 'No agent has capacity for another case.');
    assigneeId = picked;
  } else {
    const member = await prisma.workspaceMember.findFirst({
      where: { workspaceId: input.workspaceId, userId: assigneeId, role: { in: [...AGENT_ROLES] } },
      select: { userId: true },
    });
    if (!member) return fail('NOT_FOUND', 'Assignee is not an agent in this workspace.');
  }

  await prisma.$transaction([
    prisma.supportCase.updateMany({
      where: { id: current.id, workspaceId: input.workspaceId },
      data: { assigneeId },
    }),
    prisma.auditLog.create({
      data: {
        workspaceId: input.workspaceId,
        userId: input.actorId,
        action: 'CASE_ASSIGNED',
        entityType: 'SUPPORT_CASE',
        entityId: current.id,
        previousData: { assigneeId: current.assigneeId },
        newData: { assigneeId, automatic: input.assigneeId === 'auto' },
      },
    }),
  ]);
  return { ok: true, data: { id: current.id, assigneeId } };
}

export async function recordCsat(input: {
  workspaceId: string;
  actorId: string | null;
  caseId: string;
  score: number;
  comment?: string;
  now?: Date;
}): Promise<ServiceResult<{ id: string; score: number }>> {
  if (!Number.isInteger(input.score) || input.score < 1 || input.score > 5) {
    return fail('VALIDATION_FAILED', 'CSAT score must be a whole number from 1 to 5.');
  }
  const current = await prisma.supportCase.findFirst({
    where: { id: input.caseId, workspaceId: input.workspaceId },
    select: { id: true, status: true, csatRecordedAt: true },
  });
  if (!current) return fail('NOT_FOUND', 'Case was not found.');
  if (isOpenStatus(current.status)) {
    return fail('CONFLICT', 'CSAT can only be recorded after the case is resolved.');
  }
  const result = await prisma.supportCase.updateMany({
    where: { id: current.id, workspaceId: input.workspaceId, csatRecordedAt: null },
    data: {
      csatScore: input.score,
      csatComment: input.comment?.slice(0, 2000) ?? null,
      csatRecordedAt: input.now ?? new Date(),
    },
  });
  if (result.count !== 1) return fail('CONFLICT', 'CSAT has already been recorded for this case.');
  return { ok: true, data: { id: current.id, score: input.score } };
}

export async function getCase(
  workspaceId: string,
  caseId: string,
  now = new Date()
): Promise<ServiceResult<{ supportCase: unknown; sla: CaseSlaStatus | null }>> {
  const row = await prisma.supportCase.findFirst({
    where: { id: caseId, workspaceId },
    include: {
      slaPolicy: true,
      queue: { select: { id: true, name: true } },
      notes: { orderBy: { createdAt: 'asc' } },
    },
  });
  if (!row) return fail('NOT_FOUND', 'Case was not found.');
  const sla = policyInput(row.slaPolicy);
  const status = sla ? evaluateCaseSla({ ...row, openedAt: row.createdAt }, now, sla) : null;
  const { slaPolicy, ...supportCase } = row;
  return {
    ok: true,
    data: {
      supportCase: {
        ...supportCase,
        slaPolicy: slaPolicy ? { id: slaPolicy.id, name: slaPolicy.name } : null,
      },
      sla: status,
    },
  };
}

export async function getSupportMetrics(
  workspaceId: string,
  since: Date,
  now = new Date()
): Promise<SupportMetrics> {
  const rows = await prisma.supportCase.findMany({
    where: {
      workspaceId,
      OR: [{ createdAt: { gte: since } }, { status: { notIn: ['RESOLVED', 'CLOSED'] } }],
    },
    select: {
      status: true,
      priority: true,
      createdAt: true,
      firstRespondedAt: true,
      resolvedAt: true,
      firstResponseDueAt: true,
      resolutionDueAt: true,
      firstResponseBreachedAt: true,
      resolutionBreachedAt: true,
      reopenCount: true,
      csatScore: true,
    },
  });
  return computeSupportMetrics(
    rows.map(r => ({ ...r, openedAt: r.createdAt })),
    now
  );
}

export interface SweepResult {
  firstResponseBreaches: number;
  resolutionBreaches: number;
}

/**
 * Mark SLA breaches, raise a notification and escalate priority on resolution
 * breaches. Idempotent: each breach is recorded once, guarded by a
 * compare-and-set on the breach timestamp, so overlapping sweeps are safe.
 */
export async function runSlaSweep(now = new Date(), limit = 500): Promise<SweepResult> {
  const open: Prisma.SupportCaseWhereInput = { status: { notIn: ['RESOLVED', 'CLOSED'] } };
  const result: SweepResult = { firstResponseBreaches: 0, resolutionBreaches: 0 };

  const firstResponse = await prisma.supportCase.findMany({
    where: {
      ...open,
      firstRespondedAt: null,
      firstResponseBreachedAt: null,
      firstResponseDueAt: { lt: now },
    },
    select: { id: true, workspaceId: true, reference: true, subject: true, priority: true },
    take: limit,
  });
  for (const c of firstResponse) {
    const marked = await prisma.$transaction(async tx => {
      const update = await tx.supportCase.updateMany({
        where: { id: c.id, firstResponseBreachedAt: null, firstRespondedAt: null },
        data: { firstResponseBreachedAt: now },
      });
      if (update.count !== 1) return false;
      await tx.notification.create({
        data: {
          workspaceId: c.workspaceId,
          type: 'SLA_BREACH',
          title: `First response overdue: ${c.reference}`,
          message: `${c.priority} case "${c.subject}" has had no customer reply within its SLA.`,
        },
      });
      await tx.auditLog.create({
        data: {
          workspaceId: c.workspaceId,
          action: 'SLA_FIRST_RESPONSE_BREACHED',
          entityType: 'SUPPORT_CASE',
          entityId: c.id,
        },
      });
      return true;
    });
    if (marked) result.firstResponseBreaches += 1;
  }

  const resolution = await prisma.supportCase.findMany({
    where: { ...open, pausedAt: null, resolutionBreachedAt: null, resolutionDueAt: { lt: now } },
    select: { id: true, workspaceId: true, reference: true, subject: true, priority: true },
    take: limit,
  });
  for (const c of resolution) {
    const escalated = escalatedPriority(c.priority);
    const marked = await prisma.$transaction(async tx => {
      const update = await tx.supportCase.updateMany({
        where: { id: c.id, resolutionBreachedAt: null, pausedAt: null },
        data: { resolutionBreachedAt: now, priority: escalated },
      });
      if (update.count !== 1) return false;
      await tx.notification.create({
        data: {
          workspaceId: c.workspaceId,
          type: 'SLA_BREACH',
          title: `Resolution overdue: ${c.reference}`,
          message:
            escalated === c.priority
              ? `${c.priority} case "${c.subject}" has passed its resolution SLA.`
              : `Case "${c.subject}" passed its resolution SLA and was escalated from ${c.priority} to ${escalated}.`,
        },
      });
      await tx.auditLog.create({
        data: {
          workspaceId: c.workspaceId,
          action: 'SLA_RESOLUTION_BREACHED',
          entityType: 'SUPPORT_CASE',
          entityId: c.id,
          previousData: { priority: c.priority },
          newData: { priority: escalated },
        },
      });
      return true;
    });
    if (marked) result.resolutionBreaches += 1;
  }
  return result;
}
