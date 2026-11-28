import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { verifyToken } from '../../../../db';
import { isMongoConfigured, listAccounts } from '../../../../accounts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Dev mode: everyone who connected a Google Drive, from MongoDB, each with a
// key the dev browser can use to switch to that Drive.
//
// That is access to other people's Drives, so beyond the session it needs the
// NEXT_PUBLIC_DEV_PASSCODE env var, sent as X-Dev-Passcode. localStorage.devmode alone is
// only a UI flag anyone can set. Without NEXT_PUBLIC_DEV_PASSCODE the list is off.
const devPasscode = () => (process.env.NEXT_PUBLIC_DEV_PASSCODE || '').trim();

const passcodeOk = (given) => {
  const want = devPasscode();
  if (!want || !given) return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(want).digest();
  return crypto.timingSafeEqual(a, b);
};

export async function GET(req) {
  const header = req.headers.get('authorization') || '';
  const [scheme, token] = header.split(' ');
  if (scheme?.toLowerCase() !== 'bearer' || !verifyToken(token || '')) {
    return NextResponse.json({ ok: false, error: 'Unauthorized.' }, { status: 401 });
  }
  if (!isMongoConfigured()) {
    return NextResponse.json(
      { ok: false, code: 'no-db', error: 'MONGODB_URI is not set, so connections are not stored.' },
      { status: 503 }
    );
  }
  if (!devPasscode()) {
    return NextResponse.json(
      { ok: false, code: 'no-passcode', error: 'Set NEXT_PUBLIC_DEV_PASSCODE on the server to list connected Drives.' },
      { status: 403 }
    );
  }
  if (!passcodeOk(req.headers.get('x-dev-passcode') || '')) {
    return NextResponse.json(
      { ok: false, code: 'passcode', error: 'Wrong dev passcode.' },
      { status: 403 }
    );
  }
  try {
    return NextResponse.json({ ok: true, accounts: await listAccounts() });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: `Could not read connected Drives: ${err?.message || err}` },
      { status: 503 }
    );
  }
}
