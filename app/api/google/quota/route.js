import { NextResponse } from 'next/server';
import { resolveDrive, driveError } from '../../../serverDrive';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Storage used and available in the Drive this request works on: the
// connected account named by X-Drive-Account, or the shared Drive.
export async function GET(req) {
  const ctx = await resolveDrive(req);
  if (ctx.error) return ctx.error;
  if (!ctx.configured) {
    return NextResponse.json({ ok: false, error: 'Google Drive is not configured.' }, { status: 503 });
  }
  try {
    return NextResponse.json({ ok: true, quota: await ctx.drive.getQuota() });
  } catch (err) {
    return driveError(err, 'Could not read Drive storage.');
  }
}
