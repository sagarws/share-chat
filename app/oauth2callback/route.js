import { NextResponse } from 'next/server';
import { verifyState } from '../../db';
import { connectAccount } from '../../accounts';
import { exchangeCode, fetchUserInfo, createClient } from '../../drive';
import { appOrigin, redirectUri, STATE_COOKIE } from '../serverDrive';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Step 2: Google sends the browser back here after the user clicks Allow.
// Lives at /oauth2callback (not under /api) because that is the redirect URI
// already registered on the OAuth client for local development.

const STATE_MAX_AGE_MS = 10 * 60 * 1000;

const backToDrive = (req, error, path = '/drive') => {
  const url = new URL(path, appOrigin(req));
  if (error) url.searchParams.set('error', error);
  const res = NextResponse.redirect(url);
  res.cookies.delete(STATE_COOKIE);
  return res;
};

export async function GET(req) {
  const url = new URL(req.url);

  const denied = url.searchParams.get('error');
  if (denied) {
    return backToDrive(
      req,
      denied === 'access_denied' ? 'Google Drive access was not allowed.' : `Google said: ${denied}`
    );
  }

  const state = verifyState(url.searchParams.get('state'));
  const nonce = req.cookies.get(STATE_COOKIE)?.value || '';
  if (!state || !nonce || state.n !== nonce || Date.now() - Number(state.t) > STATE_MAX_AGE_MS) {
    return backToDrive(req, 'That sign-in link expired. Please try connecting again.');
  }

  const returnTo = state.r === '/drives' ? '/drives' : '/drive';

  const code = url.searchParams.get('code');
  if (!code) return backToDrive(req, 'Google did not return a sign-in code.', returnTo);

  let key;
  let entry;
  try {
    const tokens = await exchangeCode({ code, redirectUri: redirectUri(req) });
    const user = await fetchUserInfo(tokens.accessToken);
    // Uploads land in a "Share Chat" folder in the user's own Drive.
    const folder = await createClient(tokens.refreshToken).ensureAppFolder();
    // Saved to MongoDB (token encrypted) when MONGODB_URI is set; the browser
    // only gets a key naming the account.
    const connected = await connectAccount({
      ...user,
      refreshToken: tokens.refreshToken,
      rootFolderId: folder.id,
    });
    const account = connected.account;
    key = connected.key;
    // What the browser lists on the dev-mode Drives page.
    entry = {
      key,
      id: account.id,
      provider: 'google',
      email: account.email,
      name: account.name,
      picture: account.picture,
      folderId: account.rootFolderId,
    };
  } catch (err) {
    return backToDrive(req, err?.message || 'Could not connect Google Drive.', returnTo);
  }

  // The account key belongs in this browser's localStorage, next to the
  // session token, so hand it over with a tiny page that stores it and moves
  // on. It never appears in a URL or the browser history.
  //
  // 'drive-account' is the Drive in use; 'drive-accounts' lists every Drive
  // connected in this browser (one per Google account), newest first.
  const html = `<!doctype html><meta charset="utf-8"><title>Connecting…</title>
<body style="font:16px system-ui;padding:3rem">Connecting your Google Drive…
<script>
try {
  var e = ${JSON.stringify(entry).replace(/</g, '\\u003c')};
  var list = [];
  try { list = JSON.parse(localStorage.getItem('drive-accounts') || '[]'); } catch (x) {}
  if (!Array.isArray(list)) list = [];
  list = list.filter(function (a) {
    return a && a.key && !(a.email === e.email && (a.provider || 'google') === 'google');
  });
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
  res.cookies.delete(STATE_COOKIE);
  return res;
}
