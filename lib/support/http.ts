import { NextResponse } from 'next/server';
import type { ServiceFailure } from './service';

const STATUS: Record<ServiceFailure['code'], number> = {
  NOT_FOUND: 404,
  CONFLICT: 409,
  INVALID_TRANSITION: 409,
  VALIDATION_FAILED: 422,
};

const NO_STORE = { 'Cache-Control': 'no-store, private' };

export function failureResponse(failure: ServiceFailure): NextResponse {
  return NextResponse.json(
    { error: { code: failure.code, message: failure.message } },
    { status: STATUS[failure.code], headers: NO_STORE }
  );
}

export function validationResponse(message: string): NextResponse {
  return NextResponse.json(
    { error: { code: 'VALIDATION', message } },
    { status: 400, headers: NO_STORE }
  );
}

export function dataResponse(data: unknown, status = 200): NextResponse {
  return NextResponse.json({ data }, { status, headers: NO_STORE });
}
