import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { env } from '@/lib/config/env';
import { runSlaSweep } from '@/lib/support/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function hasWorkerAuthorization(request: NextRequest): boolean {
  const provided = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const expected = env.INTERNAL_API_SECRET;
  if (!provided || provided.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
}

/** Scheduled every few minutes (e.g. Vercel Cron) to record and escalate SLA breaches. */
async function sweep(request: NextRequest) {
  if (!hasWorkerAuthorization(request)) {
    return NextResponse.json(
      { error: { code: 'UNAUTHORIZED', message: 'Worker authorization is required.' } },
      { status: 401, headers: { 'Cache-Control': 'no-store' } }
    );
  }
  const result = await runSlaSweep();
  return NextResponse.json({ data: result }, { headers: { 'Cache-Control': 'no-store, private' } });
}

export async function GET(request: NextRequest) {
  return sweep(request);
}

export async function POST(request: NextRequest) {
  return sweep(request);
}
