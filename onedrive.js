// Minimal Microsoft OneDrive client (Microsoft Graph) — no SDK, just fetch.
//
// createClient(refreshToken) returns the same API as drive.js, so every route
// works unchanged whichever provider a connected account uses
// (app/serverDrive.js picks the client).
//
// Scope is Files.ReadWrite.AppFolder, the OneDrive twin of Google's
// drive.file: the app only ever sees its own folder, "Apps/<app name>" in the
// user's OneDrive, never the rest of it.
//
// Two ways Microsoft differs from Google that this file has to handle:
//
//   - Refresh tokens rotate. Every refresh returns a new one, and the caller
//     must store it (opts.onRefreshToken) or the connection eventually dies.
//   - Upload sessions take the file in chunks (multiples of 320 KiB, at most
//     60 MiB each) instead of one PUT, so browser uploads are chunked too —
//     see `chunkedUpload` below and app/files/page.js.
//
// Nothing here does I/O at import time (see CLAUDE.md).

const NO_CACHE = { cache: 'no-store' };
const GRAPH = 'https://graph.microsoft.com/v1.0';

const USER_SCOPES = [
  'offline_access',
  'openid',
  'email',
  'profile',
  'User.Read',
  'Files.ReadWrite.AppFolder',
].join(' ');

// 10 MiB: a multiple of 320 KiB, as Graph requires for every chunk but the last.
const CHUNK_BYTES = 32 * 320 * 1024;

// OneDrive has no private per-app properties like Drive's appProperties, so
// the uploader's name rides at the end of the description behind a marker.
// The zero-width space keeps it from matching anything a person types.
const UPLOADER_MARK = '\n​uploader: ';

const config = () => ({
  clientId: (process.env.MICROSOFT_CLIENT_ID || '').trim(),
  clientSecret: (process.env.MICROSOFT_CLIENT_SECRET || '').trim(),
  tenant: (process.env.MICROSOFT_TENANT || 'common').trim() || 'common',
});

const isOAuthConfigured = () => {
  const c = config();
  return Boolean(c.clientId && c.clientSecret);
};

const authority = () => `https://login.microsoftonline.com/${encodeURIComponent(config().tenant)}/oauth2/v2.0`;

// Access tokens, keyed by account (or refresh token), refreshed 60s early.
const tokenCache = new Map();
// One refresh at a time per account: parallel requests share it.
const inflight = new Map();

const reconnectError = () => {
  const err = new Error(
    'Your OneDrive connection has expired or was removed. Reconnect it on the Drive page.'
  );
  err.code = 'DRIVE_RECONNECT';
  return err;
};

const tokenRequest = async (params) => {
  const c = config();
  if (!c.clientId || !c.clientSecret) {
    throw new Error('OneDrive is not configured. Set MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET.');
  }
  const res = await fetch(`${authority()}/token`, {
    ...NO_CACHE,
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: c.clientId,
      client_secret: c.clientSecret,
      scope: USER_SCOPES,
      ...params,
    }),
  });
  const data = await res.json().catch(() => ({}));
  return { res, data };
};

const getAccessToken = async (refreshToken, cacheKey, onRefreshToken) => {
  if (!refreshToken) throw reconnectError();
  const cached = tokenCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) return cached.token;
  if (inflight.has(cacheKey)) return inflight.get(cacheKey);

  const run = (async () => {
    const { res, data } = await tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });
    if (!res.ok || !data.access_token) {
      tokenCache.delete(cacheKey);
      if (data.error === 'invalid_grant' || data.error === 'interaction_required') {
        throw reconnectError();
      }
      throw new Error(
        `OneDrive token refresh failed: ${data.error_description || data.error || res.status}`
      );
    }
    const ttl = Number(data.expires_in) || 3600;
    tokenCache.set(cacheKey, { token: data.access_token, expiresAt: Date.now() + (ttl - 60) * 1000 });
    if (data.refresh_token && data.refresh_token !== refreshToken && onRefreshToken) {
      try {
        await onRefreshToken(data.refresh_token);
      } catch (err) {
        // The old token keeps working for now; the next refresh tries again.
        console.error('[onedrive] could not store the rotated refresh token:', err?.message || err);
      }
    }
    return data.access_token;
  })();

  inflight.set(cacheKey, run);
  try {
    return await run;
  } finally {
    inflight.delete(cacheKey);
  }
};

// --- Connecting a user's OneDrive (OAuth web flow) --------------------------

const buildAuthUrl = ({ redirectUri, state }) =>
  `${authority()}/authorize?${new URLSearchParams({
    client_id: config().clientId,
    response_type: 'code',
    response_mode: 'query',
    redirect_uri: redirectUri,
    scope: USER_SCOPES,
    // Lets a browser connect a second Microsoft account instead of silently
    // reusing the signed-in one.
    prompt: 'select_account',
    state,
  })}`;

const exchangeCode = async ({ code, redirectUri }) => {
  const { res, data } = await tokenRequest({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
  });
  if (!res.ok || !data.access_token) {
    throw new Error(`Microsoft sign-in failed: ${data.error_description || data.error || res.status}`);
  }
  if (!data.refresh_token) {
    throw new Error('Microsoft did not return offline access. Please try connecting again.');
  }
  return { accessToken: data.access_token, refreshToken: data.refresh_token };
};

/** Who just connected. `sub` is namespaced so it can never collide with a Google id. */
const fetchUserInfo = async (accessToken) => {
  const res = await fetch(`${GRAPH}/me?$select=id,displayName,mail,userPrincipalName`, {
    ...NO_CACHE,
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id) throw new Error('Could not read your Microsoft account details.');
  const email = data.mail || data.userPrincipalName || '';
  return {
    sub: `ms:${data.id}`,
    email,
    name: data.displayName || email || 'Microsoft user',
    picture: '',
  };
};

/**
 * Microsoft has no endpoint to revoke one app's refresh token; the user removes
 * access at https://account.live.com/consent/Manage (or myapps.microsoft.com).
 * Disconnecting only forgets the token here.
 */
const revokeToken = async () => {};

// --- helpers ----------------------------------------------------------------

// OneDrive HTML-escapes some characters in descriptions (":" comes back as
// "&#58;"), so decode before reading the text or the uploader marker.
const decodeEntities = (s) =>
  s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

const splitDescription = (raw) => {
  const text = decodeEntities(raw || '');
  const at = text.lastIndexOf(UPLOADER_MARK);
  if (at < 0) return { description: text, uploader: '' };
  return { description: text.slice(0, at), uploader: text.slice(at + UPLOADER_MARK.length).trim() };
};

const joinDescription = (description, uploader) =>
  `${description || ''}${uploader ? `${UPLOADER_MARK}${uploader}` : ''}`;

const toFile = (item) => {
  const { description, uploader } = splitDescription(item.description);
  return {
    id: item.id,
    name: item.name,
    mime: item.file?.mimeType || 'application/octet-stream',
    size: Number(item.size) || 0,
    uploader,
    description,
    createdAt: Date.parse(item.createdDateTime) || 0,
    link: item.webUrl || '',
    shared: Boolean(item.shared),
    hasThumb: Array.isArray(item.thumbnails) ? item.thumbnails.length > 0 : Boolean(item.image),
  };
};

const graphError = async (res, what) => {
  const data = await res.json().catch(() => ({}));
  const msg = data?.error?.message || '';
  return new Error(`${what} (${res.status}).${msg ? ` ${msg.slice(0, 300)}` : ''}`);
};

/** Upload a stream or buffer to a Graph upload session, chunk by chunk. */
const putChunks = async (uploadUrl, body, size) => {
  let offset = 0;
  let last = null;

  const send = async (chunk) => {
    const end = offset + chunk.length - 1;
    const res = await fetch(uploadUrl, {
      ...NO_CACHE,
      method: 'PUT',
      headers: {
        'Content-Length': String(chunk.length),
        'Content-Range': `bytes ${offset}-${end}/${size}`,
      },
      body: chunk,
    });
    if (!res.ok) throw await graphError(res, 'OneDrive upload failed');
    offset = end + 1;
    last = res;
  };

  if (Buffer.isBuffer(body)) {
    for (let i = 0; i < body.length; i += CHUNK_BYTES) await send(body.subarray(i, i + CHUNK_BYTES));
  } else {
    const reader = body.getReader();
    let pending = [];
    let pendingBytes = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (value) {
        pending.push(Buffer.from(value));
        pendingBytes += value.length;
      }
      while (pendingBytes >= CHUNK_BYTES || (done && pendingBytes > 0)) {
        const all = Buffer.concat(pending);
        const take = done && all.length < CHUNK_BYTES ? all.length : CHUNK_BYTES;
        await send(all.subarray(0, take));
        pending = [all.subarray(take)];
        pendingBytes = all.length - take;
      }
      if (done) break;
    }
  }
  if (offset !== size) throw new Error('Upload size did not match the file.');
  return last.json().catch(() => ({}));
};

/**
 * A OneDrive client bound to one refresh token.
 *
 * @param {string} refreshToken
 * @param {object} [opts]
 * @param {string} [opts.cacheKey]        stable id for the access-token cache (the account id)
 * @param {(token: string) => Promise<void>} [opts.onRefreshToken]  store a rotated refresh token
 */
function createClient(refreshToken, { cacheKey, onRefreshToken } = {}) {
  const key = cacheKey || refreshToken;
  const authHeaders = async () => ({
    Authorization: `Bearer ${await getAccessToken(refreshToken, key, onRefreshToken)}`,
  });

  const graph = async (path, init = {}) =>
    fetch(`${GRAPH}${path}`, {
      ...NO_CACHE,
      ...init,
      headers: { ...(await authHeaders()), ...(init.headers || {}) },
    });

  const item = (id) => `/me/drive/items/${encodeURIComponent(id)}`;

  /** All children of a folder, following @odata.nextLink. */
  const children = async (folderId, extra = '') => {
    const out = [];
    let url = `${GRAPH}${item(folderId)}/children?$top=200${extra}`;
    while (url) {
      const res = await fetch(url, { ...NO_CACHE, headers: await authHeaders() });
      if (res.status === 404) {
        throw new Error('That OneDrive folder could not be found in the connected account.');
      }
      if (!res.ok) throw await graphError(res, 'OneDrive listing failed');
      const data = await res.json();
      out.push(...(data.value || []));
      url = data['@odata.nextLink'] || '';
    }
    return out;
  };

  /**
   * Open an upload session in `folderId` and return its URL. The URL is the
   * upload credential (no auth header needed) and accepts browser PUTs from
   * any origin, so the bytes never pass through this server.
   *
   * Personal OneDrive answers 400 "Invalid request" if the session request
   * carries `description` or `fileSize`, so the description (and uploader) is
   * written afterwards with setMeta() — see `metaAfterUpload`.
   */
  const createUploadSession = async ({ name, folderId }) => {
    if (!folderId) throw new Error('No destination folder selected.');
    const res = await graph(
      `${item(folderId)}:/${encodeURIComponent(name)}:/createUploadSession`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'rename', name } }),
      }
    );
    if (res.status === 404) {
      throw new Error('That OneDrive folder could not be found in the connected account.');
    }
    if (!res.ok) throw await graphError(res, 'OneDrive rejected the upload');
    const data = await res.json().catch(() => ({}));
    if (!data.uploadUrl) throw new Error('OneDrive did not return an upload session URL.');
    return data.uploadUrl;
  };

  /** Upload bytes through this server. Returns the new item id. */
  const uploadFile = async ({ name, size, uploader, description, folderId, body }) => {
    const url = await createUploadSession({ name, folderId });
    const created = await putChunks(url, body, size);
    if (!created.id) throw new Error('OneDrive did not return a file id.');
    if (description || uploader) {
      await setMeta(created.id, { description, uploader }).catch(() => {});
    }
    return created.id;
  };

  const listDriveFiles = async (folderId) => {
    if (!folderId) return [];
    const items = await children(folderId, '&$expand=thumbnails');
    return items
      .filter((i) => i.file)
      .map(toFile)
      .sort((a, b) => b.createdAt - a.createdAt);
  };

  const listSubfolders = async (parentId) => {
    if (!parentId) return [];
    let items;
    try {
      items = await children(parentId);
    } catch {
      return [];
    }
    return items
      .filter((i) => i.folder)
      .map((i) => ({ id: i.id, name: i.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  };

  const createFolder = async (name, parentId) => {
    const parent = parentId ? item(parentId) : '/me/drive/special/approot';
    const res = await graph(`${parent}/children`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, folder: {}, '@microsoft.graph.conflictBehavior': 'rename' }),
    });
    if (res.status === 404) {
      throw new Error('The parent folder could not be found in the connected OneDrive.');
    }
    if (!res.ok) throw await graphError(res, 'Could not create the folder');
    const data = await res.json();
    return { id: data.id, name: data.name };
  };

  // Same bounded breadth-first walk as drive.js.
  const buildFolderTree = async (roots, { maxDepth = 6, maxNodes = 250 } = {}) => {
    let budget = maxNodes;
    const walk = async (id, depth) => {
      if (depth >= maxDepth || budget <= 0) return [];
      const kids = await listSubfolders(id);
      const slice = kids.slice(0, Math.max(0, budget));
      budget -= slice.length;
      return Promise.all(
        slice.map(async (k) => ({ id: k.id, name: k.name, children: await walk(k.id, depth + 1) }))
      );
    };
    return Promise.all(
      roots.map(async (r) => ({ id: r.id, name: r.name, root: true, children: await walk(r.id, 0) }))
    );
  };

  const getFileMeta = async (fileId) => {
    const res = await graph(`${item(fileId)}?$expand=thumbnails`);
    if (res.status === 404) return null;
    if (!res.ok) throw await graphError(res, 'OneDrive lookup failed');
    return toFile(await res.json());
  };

  /** Raw Response for streaming. Graph answers with a redirect to a pre-signed URL. */
  const downloadFile = async (fileId) => {
    const res = await graph(`${item(fileId)}/content`);
    if (!res.ok) throw await graphError(res, 'OneDrive download failed');
    return res;
  };

  const getThumbnail = async (fileId, size = 400) => {
    // Graph's fixed sizes: small ≈ 96px, medium ≈ 176px, large ≈ 800px.
    const variant = size <= 96 ? 'small' : size <= 200 ? 'medium' : 'large';
    const res = await graph(`${item(fileId)}/thumbnails/0/${variant}/content`);
    return res.ok ? res : null;
  };

  /**
   * An "anyone with the link can view" link. Like the Drive version this
   * steps outside the app's password gate on purpose. Graph returns the
   * existing link if one was already made.
   */
  const shareFile = async (fileId) => {
    const res = await graph(`${item(fileId)}/createLink`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'view', scope: 'anonymous' }),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw await graphError(res, 'Could not share the file');
    const data = await res.json();
    return data?.link?.webUrl || null;
  };

  /** Write the description and uploader name in one PATCH. */
  const setMeta = async (fileId, { description, uploader }) => {
    const res = await graph(item(fileId), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ description: joinDescription(description, uploader) }),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw await graphError(res, 'Could not save the description');
    return splitDescription((await res.json()).description).description;
  };

  /**
   * Set the visible description. The uploader name is kept, unless one is
   * given (right after a browser upload, when the file has none yet).
   */
  const updateDescription = async (fileId, description, uploader) => {
    const meta = await getFileMeta(fileId);
    if (!meta) return null;
    return setMeta(fileId, { description, uploader: meta.uploader || uploader || '' });
  };

  const deleteFile = async (fileId) => {
    const res = await graph(item(fileId), { method: 'DELETE' });
    if (!res.ok && res.status !== 404) throw await graphError(res, 'OneDrive delete failed');
  };

  /** The app's own folder (Apps/<app name>); Graph creates it on first use. */
  const ensureAppFolder = async () => {
    // A new Microsoft account has no OneDrive until it is first opened; Graph
    // then answers 503 "pending provisioning". Retry briefly, then explain.
    let res;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      res = await graph('/me/drive/special/approot');
      if (res.status !== 503) break;
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
    if (res.status === 503) {
      throw new Error(
        'This Microsoft account has no OneDrive set up yet. Open https://onedrive.live.com ' +
          'once with the same account, wait a minute, then connect again.'
      );
    }
    if (!res.ok) throw await graphError(res, 'Could not open the app folder in OneDrive');
    const data = await res.json();
    return { id: data.id, name: data.name };
  };

  const getQuota = async () => {
    const res = await graph('/me/drive?$select=quota');
    if (!res.ok) throw await graphError(res, 'Could not read OneDrive storage');
    const q = (await res.json()).quota || {};
    const num = (v) => (v === undefined || v === null ? null : Number(v));
    return {
      limit: num(q.total),
      usage: num(q.used) ?? 0,
      usageInDrive: num(q.used) ?? 0,
      usageInDriveTrash: num(q.deleted) ?? 0,
    };
  };

  return {
    provider: 'onedrive',
    // The browser must PUT the file in Content-Range chunks of this size.
    chunkedUpload: CHUNK_BYTES,
    // Description and uploader cannot go with the upload session; the browser
    // sends them with PATCH /api/files/:id once the upload has finished.
    metaAfterUpload: true,
    getQuota,
    createUploadSession,
    uploadFile,
    listDriveFiles,
    listSubfolders,
    createFolder,
    buildFolderTree,
    getFileMeta,
    shareFile,
    updateDescription,
    getThumbnail,
    downloadFile,
    deleteFile,
    ensureAppFolder,
  };
}

module.exports = {
  isOAuthConfigured,
  createClient,
  buildAuthUrl,
  exchangeCode,
  fetchUserInfo,
  revokeToken,
};
