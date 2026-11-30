import crypto from 'node:crypto';
import { NextResponse } from 'next/server';
import { verifyToken, signState } from '../../../../db';
import { isOAuthConfigured, buildAuthUrl } from '../../../../onedrive';
import { appOrigin, microsoftRedirectUri, MS_STATE_COOKIE } from '../../../serverDrive';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Step 1 of connecting a user's OneDrive: the twin of /api/google/connect.
// The /drive page navigates here with ?token= and we bounce the browser to
// Microsoft's sign-in and consent screen.
export async function GET(req) {
  const url = new URL(req.url);
  if (!verifyToken(url.searchParams.get('token') || '')) {
    return NextResponse.redirect(new URL('/', appOrigin(req)));
  }
  if (!isOAuthConfigured()) {
    const back = new URL('/drive', appOrigin(req));
    back.searchParams.set('error', 'Microsoft sign-in is not set up on this server.');
    return NextResponse.redirect(back);
  }

  const nonce = crypto.randomBytes(16).toString('hex');
  const back = url.searchParams.get('return') === '/drives' ? '/drives' : '/drive';
  const state = signState({ n: nonce, t: Date.now(), r: back, p: 'ms' });

  const res = NextResponse.redirect(buildAuthUrl({ redirectUri: microsoftRedirectUri(req), state }));
  res.cookies.set(MS_STATE_COOKIE, nonce, {
    httpOnly: true,
    sameSite: 'lax',
    secure: appOrigin(req).startsWith('https:'),
    path: '/',
    maxAge: 10 * 60,
  });
  return res;
}
