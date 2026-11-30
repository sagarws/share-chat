import { NextResponse } from 'next/server';
import { removeAccount } from '../../../../accounts';
import { isConfigured, isOAuthConfigured, revokeToken } from '../../../../drive';
import {
  isOAuthConfigured as isMicrosoftConfigured,
  revokeToken as revokeMicrosoftToken,
} from '../../../../onedrive';
import { resolveDrive } from '../../../serverDrive';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Which Drive this browser is using. Backs the /drive page.
export async function GET(req) {
  const ctx = await resolveDrive(req);
  if (ctx.error) return ctx.error;

  const a = ctx.account;
  return NextResponse.json({
    ok: true,
    canConnect: isOAuthConfigured(),
    canConnectMicrosoft: isMicrosoftConfigured(),
    sharedConfigured: isConfigured(),
    account: a
      ? {
          id: a.id,
          provider: a.provider || 'google',
          email: a.email,
          name: a.name,
          picture: a.picture,
          folderId: a.rootFolderId,
          connectedAt: a.createdAt,
        }
      : null,
  });
}

// Disconnect: revoke the app's access (Google) and forget the account. Files
// already uploaded stay in the user's Drive or OneDrive. Microsoft has no
// per-app revoke endpoint; the user can remove access in their account.
export async function DELETE(req) {
  const ctx = await resolveDrive(req);
  if (ctx.error) return ctx.error;
  if (!ctx.account) {
    return NextResponse.json({ ok: false, error: 'No Drive is connected.' }, { status: 400 });
  }
  if (ctx.account.provider === 'onedrive') await revokeMicrosoftToken(ctx.account.refreshToken);
  else await revokeToken(ctx.account.refreshToken);
  try {
    await removeAccount(ctx.account);
  } catch (err) {
    // Access is already revoked at Google; the leftover row is harmless.
    console.error('[drive] could not delete account record:', err?.message || err);
  }
  return NextResponse.json({ ok: true });
}
