import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { hasPermission } from '@/lib/permissions';

const mocks = vi.hoisted(() => ({
  requireWorkspaceAccess: vi.fn(),
  findMany: vi.fn(),
  getCase: vi.fn(),
  transitionCase: vi.fn(),
  runSlaSweep: vi.fn(),
}));

vi.mock('@/lib/auth/require-session', () => ({
  requireWorkspaceAccess: mocks.requireWorkspaceAccess,
}));
vi.mock('@/lib/database', () => ({ prisma: { supportCase: { findMany: mocks.findMany } } }));
vi.mock('@/lib/support/service', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/support/service')>()),
  getCase: mocks.getCase,
  transitionCase: mocks.transitionCase,
  runSlaSweep: mocks.runSlaSweep,
}));

import { GET as listCases } from '@/app/api/support/cases/route';
import { GET as getCaseRoute, PATCH } from '@/app/api/support/cases/[id]/route';
import { POST as sweep } from '@/app/api/internal/support/sla-sweep/route';

const params = { params: Promise.resolve({ id: 'case-b' }) };

describe('support case authorization', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireWorkspaceAccess.mockResolvedValue({
      workspaceId: 'ws-a',
      userId: 'user-a',
      role: 'OPERATOR',
    });
    mocks.findMany.mockResolvedValue([]);
  });

  it('lists only the caller workspace, ignoring a workspaceId in the query', async () => {
    const res = await listCases(
      new NextRequest('https://x.test/api/support/cases?workspaceId=ws-b')
    );
    expect(res.status).toBe(200);
    expect(mocks.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ workspaceId: 'ws-a' }) })
    );
  });

  it('looks up a case id within the caller workspace only', async () => {
    mocks.getCase.mockResolvedValue({
      ok: false,
      code: 'NOT_FOUND',
      message: 'Case was not found.',
    });
    const res = await getCaseRoute(
      new NextRequest('https://x.test/api/support/cases/case-b'),
      params
    );
    expect(res.status).toBe(404);
    expect(mocks.getCase).toHaveBeenCalledWith('ws-a', 'case-b');
  });

  it('requires the manage permission to change a case', async () => {
    mocks.transitionCase.mockResolvedValue({
      ok: true,
      data: { id: 'case-b', status: 'RESOLVED' },
    });
    const res = await PATCH(
      new NextRequest('https://x.test/api/support/cases/case-b', {
        method: 'PATCH',
        body: JSON.stringify({ action: 'transition', status: 'RESOLVED' }),
      }),
      params
    );
    expect(res.status).toBe(200);
    expect(mocks.requireWorkspaceAccess).toHaveBeenCalledWith(
      expect.anything(),
      undefined,
      'cases:manage'
    );
    expect(mocks.transitionCase).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'ws-a', actorId: 'user-a', caseId: 'case-b' })
    );
  });

  it('rejects malformed actions without calling the service', async () => {
    const res = await PATCH(
      new NextRequest('https://x.test/api/support/cases/case-b', {
        method: 'PATCH',
        body: JSON.stringify({ action: 'transition', status: 'DELETED' }),
      }),
      params
    );
    expect(res.status).toBe(400);
    expect(mocks.transitionCase).not.toHaveBeenCalled();
  });

  it('gives read-only roles view access but no case changes or configuration', () => {
    for (const role of ['ANALYST', 'VIEWER'] as const) {
      expect(hasPermission(role, 'cases:view')).toBe(true);
      expect(hasPermission(role, 'cases:manage')).toBe(false);
      expect(hasPermission(role, 'support:configure')).toBe(false);
    }
    expect(hasPermission('OPERATOR', 'cases:manage')).toBe(true);
    expect(hasPermission('OPERATOR', 'support:configure')).toBe(false);
    expect(hasPermission('ADMIN', 'support:configure')).toBe(true);
  });

  it('protects the SLA sweep with the internal worker secret', async () => {
    const denied = await sweep(
      new NextRequest('https://x.test/api/internal/support/sla-sweep', { method: 'POST' })
    );
    expect(denied.status).toBe(401);
    const wrong = await sweep(
      new NextRequest('https://x.test/api/internal/support/sla-sweep', {
        method: 'POST',
        headers: { authorization: 'Bearer wrong' },
      })
    );
    expect(wrong.status).toBe(401);
    expect(mocks.runSlaSweep).not.toHaveBeenCalled();

    mocks.runSlaSweep.mockResolvedValue({ firstResponseBreaches: 0, resolutionBreaches: 0 });
    const ok = await sweep(
      new NextRequest('https://x.test/api/internal/support/sla-sweep', {
        method: 'POST',
        headers: { authorization: `Bearer ${process.env.INTERNAL_API_SECRET}` },
      })
    );
    expect(ok.status).toBe(200);
  });
});
