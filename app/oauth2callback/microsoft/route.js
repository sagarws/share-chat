import { NextResponse } from 'next/server';
import { verifyState } from '../../../db';
import { connectAccount } from '../../../accounts';
import { exchangeCode, fetchUserInfo, createClient } from '../../../onedrive';
import { appOrigin, microsoftRedirectUri, MS_STATE_COOKIE } from '../../serverDrive';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Step 2: Microsoft sends the browser back here after sign-in and consent.
// Every origin needs <origin>/oauth2callback/microsoft registered as a Web
// redirect URI on the app registration in Azure.

const STATE_MAX_AGE_MS = 10 * 60 * 1000;

const back = (req, error, path = '/drive') => {
  const url = new URL(path, appOrigin(req));
  if (error) url.searchParams.set('error', error);
  const res = NextResponse.redirect(url);
  res.cookies.delete(MS_STATE_COOKIE);
  return res;
};

export async function GET(req) {
  const url = new URL(req.url);

  const denied = url.searchParams.get('error');
  if (denied) {
    const detail = url.searchParams.get('error_description') || denied;
    return back(
      req,
      denied === 'access_denied' ? 'OneDrive access was not allowed.' : `Microsoft said: ${detail.slice(0, 300)}`
    );
  }

  const state = verifyState(url.searchParams.get('state'));
  const nonce = req.cookies.get(MS_STATE_COOKIE)?.value || '';
  if (
    !state ||
    state.p !== 'ms' ||
    !nonce ||
    state.n !== nonce ||
    Date.now() - Number(state.t) > STATE_MAX_AGE_MS
  ) {
    return back(req, 'That sign-in link expired. Please try connecting again.');
  }

  const returnTo = state.r === '/drives' ? '/drives' : '/drive';

  const code = url.searchParams.get('code');
  if (!code) return back(req, 'Microsoft did not return a sign-in code.', returnTo);

  let entry;
  try {
    const tokens = await exchangeCode({ code, redirectUri: microsoftRedirectUri(req) });
    const user = await fetchUserInfo(tokens.accessToken);
    // Uploads land in the app's own folder: Apps/<app name> in their OneDrive.
    const folder = await createClient(tokens.refreshToken).ensureAppFolder();
    const { account, key } = await connectAccount({
      ...user,
      provider: 'onedrive',
      refreshToken: tokens.refreshToken,
      rootFolderId: folder.id,
    });
    entry = {
      key,
      id: account.id,
      provider: 'onedrive',
      email: account.email,
      name: account.name,
      picture: account.picture,
      folderId: account.rootFolderId,
    };
  } catch (err) {
    return back(req, err?.message || 'Could not connect OneDrive.', returnTo);
  }

  // Same hand-over as the Google callback: store the key in localStorage,
  // never in a URL.
  const html = `<!doctype html><meta charset="utf-8"><title>Connecting…</title>
<body style="font:16px system-ui;padding:3rem">Connecting your OneDrive…
<script>
try {
  var e = ${JSON.stringify(entry).replace(/</g, '\\u003c')};
  var list = [];
  try { list = JSON.parse(localStorage.getItem('drive-accounts') || '[]'); } catch (x) {}
  if (!Array.isArray(list)) list = [];
  list = list.filter(function (a) { return a && a.key && a.id !== e.id; });
  list.unshift(e);
  localStorage.setItem('drive-accounts', JSON.stringify(list));
  localStorage.setItem('drive-account', e.key);
} catch (x) {}
location.replace(${JSON.stringify(returnTo + '?connected=1')});
</script>`;
  const res = new NextResponse(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    },
  });
  res.cookies.delete(MS_STATE_COOKIE);
  return res;
}
