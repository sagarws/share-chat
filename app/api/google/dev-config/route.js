import { NextResponse } from 'next/server';
import { verifyToken } from '../../../../db';
import { isMongoConfigured } from '../../../../accounts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Dev-mode Drives page: the server's Drive-related configuration, including
// the NEXT_PUBLIC_DEV_PASSCODE value itself (shown on the page by the owner's choice).
// Any signed-in session can read it, so NEXT_PUBLIC_DEV_PASSCODE does not keep other
// signed-in users out of the connected-Drives list.
// Computed key: see app/api/google/accounts/route.js.
const env = (name) => {
  const value = process.env[name];
  return typeof value === 'string' ? value.trim() : '';
};

export async function GET(req) {
  const header = req.headers.get('authorization') || '';
  const [scheme, token] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !verifyToken(token || '')) {
    return NextResponse.json({ ok: false, error: 'Unauthorized.' }, { status: 401 });
  }
  return NextResponse.json({
    ok: true,
    mongo: isMongoConfigured(),
    authSecret: Boolean(env('AUTH_SECRET')),
    microsoft: Boolean(env('MICROSOFT_CLIENT_ID') && env('MICROSOFT_CLIENT_SECRET')),
    devPasscode: env('NEXT_PUBLIC_DEV_PASSCODE'),
  });
}
