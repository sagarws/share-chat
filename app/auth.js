'use client';

// Client-side view of the session minted by POST /api/login. The token itself
// is the only thing that matters — every server route re-verifies it, so the
// checks here are just to avoid rendering screens the server would reject.

export const AUTH_KEY = 'chat-auth';
export const EDIT_KEY = 'edit';

export const readAuth = () => {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(AUTH_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

export const clearAuth = () => {
  if (typeof window !== 'undefined') window.localStorage.removeItem(AUTH_KEY);
};

// Cheap client-side gate: was the token still in-window last we heard? The
// authoritative check is server-side — POST /api/login mints it, and every
// mutating call (socket handshake, /api/files) verifies it.
export const isAuthValid = () => {
  const rec = readAuth();
  if (!rec || typeof rec !== 'object') return false;
  if (typeof rec.token !== 'string' || !rec.token) return false;
  if (typeof rec.expiresAt !== 'number') return false;
  return rec.expiresAt > Date.now();
};

export const getToken = () => readAuth()?.token || '';

export const isEditMode = () =>
  typeof window !== 'undefined' && window.localStorage.getItem(EDIT_KEY) === 'true';

// Dev mode: localStorage.devmode === 'true'. Only a dev-mode browser may use
// the shared Drive (GOOGLE_REFRESH_TOKEN) without connecting its own; every
// other browser must connect a Google Drive first.
//
// This is a UI gate, not a security boundary — anyone can set the flag.
export const DEV_KEY = 'devmode';

export const isDevMode = () => {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(DEV_KEY) === 'true';
  } catch {
    return false;
  }
};

/** May this browser use File Share right now? */
export const canUseFiles = () => isDevMode() || Boolean(getDriveAccount());

// --- Connected Google Drive -------------------------------------------------
//
// A browser that connected its own Google Drive on the /drive page holds an
// account key here (written by /oauth2callback). Every Drive request sends it
// so the server uses that Drive instead of the shared one.

export const DRIVE_KEY = 'drive-account';

export const getDriveAccount = () => {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(DRIVE_KEY) || '';
  } catch {
    return '';
  }
};

// Every Drive connected in this browser, newest first:
// [{ key, email, name, picture, folderId }]. Written by /oauth2callback; the
// dev-mode Drives page switches between them. Only one is in use at a time:
// the one whose key is in DRIVE_KEY ('' = the shared Drive).
export const DRIVES_KEY = 'drive-accounts';

export const getDriveAccounts = () => {
  if (typeof window === 'undefined') return [];
  let list = [];
  try {
    list = JSON.parse(window.localStorage.getItem(DRIVES_KEY) || '[]');
  } catch {
    list = [];
  }
  if (!Array.isArray(list)) list = [];
  list = list.filter((a) => a && typeof a.key === 'string' && a.key);
  // A Drive connected before the list existed is only in DRIVE_KEY.
  const active = getDriveAccount();
  if (active && !list.some((a) => a.key === active)) list.unshift({ key: active });
  return list;
};

const saveDriveAccounts = (list) => {
  try {
    window.localStorage.setItem(DRIVES_KEY, JSON.stringify(list));
  } catch {
    // storage disabled — nothing to persist
  }
};

/** Fill in profile details for a stored Drive (e.g. one migrated without them). */
export const updateDriveAccount = (key, info) => {
  saveDriveAccounts(getDriveAccounts().map((a) => (a.key === key ? { ...a, ...info, key } : a)));
};

/** Add (or refresh) a Drive in this browser's list, newest first. */
export const addDriveAccount = (entry) => {
  if (!entry?.key) return;
  const rest = getDriveAccounts().filter(
    (a) =>
      a.key !== entry.key &&
      !(entry.id && a.id === entry.id) &&
      !(entry.email && a.email === entry.email)
  );
  saveDriveAccounts([entry, ...rest]);
};

/** Swap a stored key for a new one (same Drive), keeping it in use if it was. */
export const replaceDriveKey = (oldKey, newKey, extra = {}) => {
  if (!oldKey || !newKey || oldKey === newKey) return;
  const wasActive = getDriveAccount() === oldKey;
  saveDriveAccounts(
    getDriveAccounts().map((a) => (a.key === oldKey ? { ...a, ...extra, key: newKey } : a))
  );
  if (wasActive) setActiveDrive(newKey);
};

/** Use this Drive from now on ('' = the shared Drive). */
export const setActiveDrive = (key) => {
  if (typeof window === 'undefined') return;
  try {
    if (key) window.localStorage.setItem(DRIVE_KEY, key);
    else window.localStorage.removeItem(DRIVE_KEY);
  } catch {
    // storage disabled
  }
};

/** Forget one Drive. If it was in use, nothing is in use afterwards. */
export const removeDriveAccount = (key) => {
  if (typeof window === 'undefined') return;
  saveDriveAccounts(getDriveAccounts().filter((a) => a.key !== key));
  if (getDriveAccount() === key) setActiveDrive('');
};

/** Forget the Drive in use (its connection is gone). */
export const clearDriveAccount = () => {
  const key = getDriveAccount();
  if (key) removeDriveAccount(key);
  else setActiveDrive('');
};

/** Headers for an authenticated API call: session token plus Drive account. */
export const apiHeaders = (extra = {}) => {
  const headers = { Authorization: `Bearer ${getToken()}`, ...extra };
  const account = getDriveAccount();
  if (account) headers['X-Drive-Account'] = account;
  return headers;
};

/** The same, as a query string, for <a>/<img> URLs that cannot set headers. */
export const authQuery = () => {
  const params = new URLSearchParams({ token: getToken() });
  const account = getDriveAccount();
  if (account) params.set('account', account);
  return params.toString();
};
