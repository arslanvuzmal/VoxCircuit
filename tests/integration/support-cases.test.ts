import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  const tx = {
    supportCase: { create: vi.fn(), updateMany: vi.fn() },
    caseNote: { create: vi.fn() },
    auditLog: { create: vi.fn() },
    notification: { create: vi.fn() },
  };
  return {
    tx,
    prisma: {
      conversation: { findFirst: vi.fn() },
      contact: { findFirst: vi.fn() },
      supportCase: {
        findFirst: vi.fn(),
        findMany: vi.fn(),
        updateMany: vi.fn(),
        groupBy: vi.fn(),
      },
      supportQueue: { findMany: vi.fn() },
      slaPolicy: { findFirst: vi.fn() },
      workspaceMember: { findFirst: vi.fn(), findMany: vi.fn() },
      auditLog: { create: vi.fn() },
      $transaction: vi.fn(async (input: ((client: typeof tx) => unknown) | Promise<unknown>[]) =>
        Array.isArray(input) ? Promise.all(input) : input(tx)
      ),
    },
  };
});

vi.mock('@/lib/database', () => ({ prisma: mocks.prisma }));

import {
  addCaseNote,
  assignCase,
  createCase,
  recordCsat,
  runSlaSweep,
  transitionCase,
} from '@/lib/support/service';

const { prisma, tx } = mocks;
const NOW = new Date('2026-12-11T09:00:00Z'); // Friday 10:00 in Budapest
const policyRow = {
  id: 'sla-high',
  name: 'High',
  priority: 'HIGH',
  firstResponseMinutes: 60,
  resolutionMinutes: 480,
  atRiskPercent: 80,
  timeZone: 'Europe/Budapest',
  businessHours: {
    '1': [{ start: '09:00', end: '17:00' }],
    '2': [{ start: '09:00', end: '17:00' }],
    '3': [{ start: '09:00', end: '17:00' }],
    '4': [{ start: '09:00', end: '17:00' }],
    '5': [{ start: '09:00', end: '17:00' }],
  },
  holidays: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  prisma.supportQueue.findMany.mockResolvedValue([
    { id: 'q-billing', name: 'Billing', skills: ['refund'], isDefault: false },
    { id: 'q-general', name: 'General', skills: [], isDefault: true },
  ]);
  prisma.slaPolicy.findFirst.mockResolvedValue(policyRow);
  prisma.supportCase.findFirst.mockResolvedValue(null);
  tx.supportCase.create.mockImplementation(async ({ data }) => ({
    id: 'case-1',
    reference: data.reference,
  }));
  tx.supportCase.updateMany.mockResolvedValue({ count: 1 });
});

describe('creating cases', () => {
  it('creates a case from a conversation in the caller workspace with triage, routing and SLA', async () => {
    prisma.conversation.findFirst.mockResolvedValue({
      id: 'conv-1',
      contactId: 'contact-1',
      channel: 'PHONE',
      intent: 'refund',
      topic: 'Charged twice for order 1182',
      urgency: null,
      sentiment: 'neutral',
      summary: 'Customer was double charged and wants a refund.',
    });
    prisma.contact.findFirst.mockResolvedValue({ id: 'contact-1' });

    const result = await createCase({
      workspaceId: 'ws-a',
      actorId: 'user-1',
      conversationId: 'conv-1',
      now: NOW,
    });

    expect(result).toMatchObject({ ok: true, data: { id: 'case-1' } });
    expect(prisma.conversation.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'conv-1', workspaceId: 'ws-a' } })
    );
    expect(prisma.contact.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'contact-1', workspaceId: 'ws-a' } })
    );
    const data = tx.supportCase.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      workspaceId: 'ws-a',
      subject: 'Charged twice for order 1182',
      priority: 'HIGH',
      channel: 'PHONE',
      contactId: 'contact-1',
      queueId: 'q-billing',
      slaPolicyId: 'sla-high',
      firstResponseDueAt: new Date('2026-12-11T10:00:00Z'),
      resolutionDueAt: new Date('2026-12-14T09:00:00Z'),
    });
    expect(data.reference).toMatch(/^CS-20261211-[0-9A-F]{6}$/);
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ action: 'CASE_CREATED' }) })
    );
  });

  it('does not read another workspace conversation', async () => {
    prisma.conversation.findFirst.mockResolvedValue(null);
    const result = await createCase({
      workspaceId: 'ws-a',
      actorId: 'u',
      conversationId: 'conv-b',
    });
    expect(result).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(tx.supportCase.create).not.toHaveBeenCalled();
  });

  it('refuses a second open case for the same conversation', async () => {
    prisma.conversation.findFirst.mockResolvedValue({ id: 'conv-1', contactId: null });
    prisma.supportCase.findFirst.mockResolvedValue({ id: 'case-0', reference: 'CS-1' });
    const result = await createCase({
      workspaceId: 'ws-a',
      actorId: 'u',
      conversationId: 'conv-1',
    });
    expect(result).toMatchObject({ ok: false, code: 'CONFLICT' });
  });

  it('rejects a contact from another workspace', async () => {
    prisma.contact.findFirst.mockResolvedValue(null);
    const result = await createCase({
      workspaceId: 'ws-a',
      actorId: 'u',
      subject: 'Help',
      contactId: 'c-b',
    });
    expect(result).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  });

  it('runs without an SLA policy and records no due dates', async () => {
    prisma.slaPolicy.findFirst.mockResolvedValue(null);
    await createCase({ workspaceId: 'ws-a', actorId: 'u', subject: 'General question', now: NOW });
    expect(tx.supportCase.create.mock.calls[0][0].data).toMatchObject({
      priority: 'NORMAL',
      queueId: 'q-general',
      firstResponseDueAt: null,
      resolutionDueAt: null,
    });
  });
});

describe('working cases', () => {
  const openCase = {
    id: 'case-1',
    status: 'OPEN',
    resolutionDueAt: new Date('2026-12-14T09:00:00Z'),
    pausedAt: null,
    resolvedAt: null,
    closedAt: null,
    reopenCount: 0,
    slaPolicy: policyRow,
  };

  it('transitions with compare-and-set on the current status', async () => {
    prisma.supportCase.findFirst.mockResolvedValue(openCase);
    const result = await transitionCase({
      workspaceId: 'ws-a',
      actorId: 'u',
      caseId: 'case-1',
      to: 'RESOLVED',
      now: NOW,
    });
    expect(result).toEqual({ ok: true, data: { id: 'case-1', status: 'RESOLVED' } });
    expect(tx.supportCase.updateMany).toHaveBeenCalledWith({
      where: { id: 'case-1', workspaceId: 'ws-a', status: 'OPEN' },
      data: { status: 'RESOLVED', resolvedAt: NOW },
    });
  });

  it('reports a conflict when the case changed concurrently', async () => {
    prisma.supportCase.findFirst.mockResolvedValue(openCase);
    tx.supportCase.updateMany.mockResolvedValue({ count: 0 });
    const result = await transitionCase({
      workspaceId: 'ws-a',
      actorId: 'u',
      caseId: 'case-1',
      to: 'RESOLVED',
    });
    expect(result).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('rejects invalid transitions before writing', async () => {
    prisma.supportCase.findFirst.mockResolvedValue({ ...openCase, status: 'CLOSED' });
    const result = await transitionCase({
      workspaceId: 'ws-a',
      actorId: 'u',
      caseId: 'case-1',
      to: 'PENDING_CUSTOMER',
    });
    expect(result).toMatchObject({ ok: false, code: 'INVALID_TRANSITION' });
    expect(tx.supportCase.updateMany).not.toHaveBeenCalled();
  });

  it('records the first public reply as the first response and opens a NEW case', async () => {
    prisma.supportCase.findFirst.mockResolvedValue({
      id: 'case-1',
      status: 'NEW',
      firstRespondedAt: null,
    });
    tx.caseNote.create.mockResolvedValue({ id: 'note-1' });
    const result = await addCaseNote({
      workspaceId: 'ws-a',
      actorId: 'u',
      caseId: 'case-1',
      body: 'Hi, looking into it',
      visibility: 'PUBLIC',
      now: NOW,
    });
    expect(result).toEqual({ ok: true, data: { id: 'note-1', firstResponseRecorded: true } });
    expect(tx.supportCase.updateMany).toHaveBeenCalledWith({
      where: { id: 'case-1', workspaceId: 'ws-a', firstRespondedAt: null },
      data: { firstRespondedAt: NOW, status: 'OPEN' },
    });
  });

  it('does not count internal notes as a response', async () => {
    prisma.supportCase.findFirst.mockResolvedValue({
      id: 'case-1',
      status: 'OPEN',
      firstRespondedAt: null,
    });
    tx.caseNote.create.mockResolvedValue({ id: 'note-2' });
    const result = await addCaseNote({
      workspaceId: 'ws-a',
      actorId: 'u',
      caseId: 'case-1',
      body: 'Escalating to tier 2',
      visibility: 'INTERNAL',
    });
    expect(result).toMatchObject({ ok: true, data: { firstResponseRecorded: false } });
    expect(tx.supportCase.updateMany).not.toHaveBeenCalled();
  });

  it('assigns only agents who are members of the workspace', async () => {
    prisma.supportCase.findFirst.mockResolvedValue({
      id: 'case-1',
      status: 'OPEN',
      assigneeId: null,
    });
    prisma.workspaceMember.findFirst.mockResolvedValue(null);
    const denied = await assignCase({
      workspaceId: 'ws-a',
      actorId: 'u',
      caseId: 'case-1',
      assigneeId: 'user-from-b',
    });
    expect(denied).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(prisma.workspaceMember.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ workspaceId: 'ws-a', userId: 'user-from-b' }),
      })
    );
  });

  it('auto-assigns the least-loaded agent', async () => {
    prisma.supportCase.findFirst.mockResolvedValue({
      id: 'case-1',
      status: 'OPEN',
      assigneeId: null,
    });
    prisma.workspaceMember.findMany.mockResolvedValue([{ userId: 'u-1' }, { userId: 'u-2' }]);
    prisma.supportCase.groupBy.mockResolvedValue([{ assigneeId: 'u-1', _count: { _all: 4 } }]);
    prisma.supportCase.updateMany.mockResolvedValue({ count: 1 });
    const result = await assignCase({
      workspaceId: 'ws-a',
      actorId: 'u',
      caseId: 'case-1',
      assigneeId: 'auto',
    });
    expect(result).toEqual({ ok: true, data: { id: 'case-1', assigneeId: 'u-2' } });
  });

  it('accepts CSAT once, only after resolution', async () => {
    prisma.supportCase.findFirst.mockResolvedValue({
      id: 'case-1',
      status: 'OPEN',
      csatRecordedAt: null,
    });
    expect(
      await recordCsat({ workspaceId: 'ws-a', actorId: null, caseId: 'case-1', score: 5 })
    ).toMatchObject({ code: 'CONFLICT' });

    prisma.supportCase.findFirst.mockResolvedValue({
      id: 'case-1',
      status: 'RESOLVED',
      csatRecordedAt: null,
    });
    prisma.supportCase.updateMany.mockResolvedValue({ count: 1 });
    expect(
      await recordCsat({ workspaceId: 'ws-a', actorId: null, caseId: 'case-1', score: 4 })
    ).toMatchObject({ ok: true });

    prisma.supportCase.updateMany.mockResolvedValue({ count: 0 });
    expect(
      await recordCsat({ workspaceId: 'ws-a', actorId: null, caseId: 'case-1', score: 4 })
    ).toMatchObject({ code: 'CONFLICT' });
    expect(
      await recordCsat({ workspaceId: 'ws-a', actorId: null, caseId: 'case-1', score: 6 })
    ).toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('SLA sweep', () => {
  it('records each breach once, notifies, and escalates resolution breaches', async () => {
    prisma.supportCase.findMany
      .mockResolvedValueOnce([
        { id: 'c-1', workspaceId: 'ws-a', reference: 'CS-1', subject: 'A', priority: 'NORMAL' },
      ])
      .mockResolvedValueOnce([
        { id: 'c-2', workspaceId: 'ws-b', reference: 'CS-2', subject: 'B', priority: 'HIGH' },
        { id: 'c-3', workspaceId: 'ws-b', reference: 'CS-3', subject: 'C', priority: 'LOW' },
      ]);
    tx.supportCase.updateMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 }); // already marked by a concurrent sweep

    const result = await runSlaSweep(NOW);

    expect(result).toEqual({ firstResponseBreaches: 1, resolutionBreaches: 1 });
    expect(tx.supportCase.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: 'c-2', resolutionBreachedAt: null, pausedAt: null },
      data: { resolutionBreachedAt: NOW, priority: 'URGENT' },
    });
    expect(tx.notification.create).toHaveBeenCalledTimes(2);
    expect(tx.notification.create.mock.calls[1][0].data).toMatchObject({
      workspaceId: 'ws-b',
      type: 'SLA_BREACH',
    });
  });
});
