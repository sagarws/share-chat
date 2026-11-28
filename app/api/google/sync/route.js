import { NextResponse } from 'next/server';
import { verifyToken } from '../../../../db';
import { isMongoConfigured, syncKeys } from '../../../../accounts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Called once per app version by every signed-in browser (see app/DriveSync.js)
// with the Drive keys it holds. Connections the browser has but MongoDB does
// not are written to MongoDB, and old token-carrying keys come back replaced
// by database keys.
const MAX_KEYS = 20;

export async function POST(req) {
  const header = req.headers.get('authorization') || '';
  const [scheme, token] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !verifyToken(token || '')) {
    return NextResponse.json({ ok: false, error: 'Unauthorized.' }, { status: 401 });
  }
  if (!isMongoConfigured()) {
    // Nothing to sync into yet; the browser tries again on a later launch.
    return NextResponse.json({ ok: true, skipped: true, results: [] });
  }

  const body = await req.json().catch(() => ({}));
  const keys = Array.isArray(body.keys)
    ? [...new Set(body.keys.filter((k) => typeof k === 'string' && k && k.length < 4096))].slice(
        0,
        MAX_KEYS
      )
    : [];

  try {
    return NextResponse.json({ ok: true, results: await syncKeys(keys) });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: `Could not sync Drive connections: ${err?.message || err}` },
      { status: 503 }
    );
  }
}
