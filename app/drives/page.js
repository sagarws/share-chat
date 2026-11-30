'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import Shell from '../Shell';
import StorageBar from '../StorageBar';
import {
  clearAuth,
  isAuthValid,
  isDevMode,
  getToken,
  getDriveAccount,
  getDriveAccounts,
  addDriveAccount,
  setActiveDrive,
  removeDriveAccount,
  updateDriveAccount,
} from '../auth';

const PASSCODE_KEY = 'dev-passcode';

const readPasscode = () => {
  try {
    return window.localStorage.getItem(PASSCODE_KEY) || '';
  } catch {
    return '';
  }
};

const when = (ts) => {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 60_000) return 'just now';
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)} min ago`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)} h ago`;
  return new Date(ts).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
};

/**
 * Dev mode only (localStorage.devmode === 'true').
 *
 * Every Google Drive connected to the app (from MongoDB, behind the server's
 * NEXT_PUBLIC_DEV_PASSCODE), plus the shared Drive, each with a toggle. Exactly one is in
 * use at a time: File Share uploads to the one switched on.
 *
 * Without MongoDB or a passcode it falls back to the Drives connected in this
 * browser.
 */
export default function DrivesPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [local, setLocal] = useState([]); // Drives connected in this browser
  const [all, setAll] = useState(null); // everyone's, from MongoDB; null = unavailable
  const [listState, setListState] = useState('loading'); // loading|ok|passcode|off
  const [listMsg, setListMsg] = useState('');
  const [passcode, setPasscode] = useState('');
  const [activeKey, setActiveKey] = useState('');
  const [activeId, setActiveId] = useState('');
  const [shared, setShared] = useState(false);
  const [canConnect, setCanConnect] = useState(true);
  const [status, setStatus] = useState({}); // key -> 'expired'
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');
  const [config, setConfig] = useState(null); // GET /api/google/dev-config

  const logout = useCallback(() => {
    clearAuth();
    router.replace('/');
  }, [router]);

  const refreshLocal = useCallback(() => {
    setLocal(getDriveAccounts());
    setActiveKey(getDriveAccount());
  }, []);

  // Ask the server about one Drive key ('' = shared): whether it still works,
  // its account id (to mark it "in use"), and missing profile details.
  const check = useCallback(
    async (key) => {
      const headers = { Authorization: `Bearer ${getToken()}` };
      if (key) headers['X-Drive-Account'] = key;
      try {
        const res = await fetch('/api/google/account', { headers, cache: 'no-store' });
        if (res.status === 401) return logout();
        const data = await res.json().catch(() => ({}));
        if (!key) {
          if (data.ok) {
            setShared(Boolean(data.sharedConfigured));
            setCanConnect(Boolean(data.canConnect));
          }
          return;
        }
        if (res.status === 409) {
          setStatus((s) => ({ ...s, [key]: 'expired' }));
          return;
        }
        if (data.ok && data.account) {
          const { id, provider, email, name, picture, folderId } = data.account;
          updateDriveAccount(key, { id, provider, email, name, picture, folderId });
          if (key === getDriveAccount()) setActiveId(id || '');
          refreshLocal();
        }
      } catch {
        // offline — leave the row as it is
      }
    },
    [logout, refreshLocal]
  );

  const loadAll = useCallback(
    async (code = readPasscode()) => {
      setListState('loading');
      try {
        const res = await fetch('/api/google/accounts', {
          headers: { Authorization: `Bearer ${getToken()}`, 'X-Dev-Passcode': code },
          cache: 'no-store',
        });
        if (res.status === 401) return logout();
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok) {
          setAll(data.accounts || []);
          setListState('ok');
          setListMsg('');
          return;
        }
        setAll(null);
        if (data.code === 'passcode') {
          setListState('passcode');
          setListMsg(code ? 'Wrong passcode.' : '');
        } else {
          setListState('off');
          setListMsg(data.error || 'The list of connected Drives is not available.');
        }
      } catch {
        setAll(null);
        setListState('off');
        setListMsg('Could not reach the server.');
      }
    },
    [logout]
  );

  useEffect(() => {
    if (!isAuthValid()) {
      try {
        window.sessionStorage.setItem('post-login-redirect', '/drives');
      } catch {
        // storage disabled
      }
      router.replace('/');
      return;
    }
    if (!isDevMode()) {
      router.replace('/drive');
      return;
    }
    setReady(true);

    const params = new URLSearchParams(window.location.search);
    if (params.get('error')) setError(params.get('error'));
    if (params.get('connected')) setNotice('Google Drive connected and switched on.');
    if (params.toString()) window.history.replaceState({}, '', '/drives');

    refreshLocal();
    check('');
    for (const a of getDriveAccounts()) check(a.key);

    (async () => {
      let code = readPasscode();
      try {
        const res = await fetch('/api/google/dev-config', {
          headers: { Authorization: `Bearer ${getToken()}` },
          cache: 'no-store',
        });
        const data = await res.json().catch(() => ({}));
        if (data.ok) {
          setConfig(data);
          if (data.devPasscode) {
            code = data.devPasscode;
            try {
              window.localStorage.setItem(PASSCODE_KEY, code);
            } catch {
              // storage disabled
            }
          }
        }
      } catch {
        // fall back to a remembered passcode
      }
      loadAll(code);
    })();
  }, [router, refreshLocal, check, loadAll]);

  const use = (row) => {
    setError('');
    setNotice('');
    if (!row || row.shared) {
      setActiveDrive('');
      setActiveId('');
    } else {
      // Remember it in this browser too, so File Share and the Google Drive
      // page know about it.
      addDriveAccount({
        key: row.key,
        id: row.id,
        provider: row.provider || 'google',
        email: row.email,
        name: row.name,
        picture: row.picture,
        folderId: row.folderId,
      });
      setActiveDrive(row.key);
      setActiveId(row.id || '');
    }
    refreshLocal();
  };

  const submitPasscode = (e) => {
    e.preventDefault();
    const code = passcode.trim();
    if (!code) return;
    try {
      window.localStorage.setItem(PASSCODE_KEY, code);
    } catch {
      // storage disabled — works for this visit only
    }
    setPasscode('');
    loadAll(code);
  };

  const connect = (provider = 'google') => {
    if (!isAuthValid()) return logout();
    setBusy(provider === 'onedrive' ? 'connect-ms' : 'connect');
    const base = provider === 'onedrive' ? '/api/microsoft/connect' : '/api/google/connect';
    window.location.href = `${base}?token=${encodeURIComponent(getToken())}&return=%2Fdrives`;
  };

  const remove = async (row) => {
    const label = row.email || 'this Google Drive';
    if (
      !window.confirm(
        `Disconnect ${label}?\n\nFiles already uploaded stay in that Drive. ` +
        'The app loses access to it, for every browser that uses it.'
      )
    ) {
      return;
    }
    setBusy(row.key);
    setError('');
    setNotice('');
    try {
      const res = await fetch('/api/google/account', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${getToken()}`, 'X-Drive-Account': row.key },
      });
      if (res.status === 401) return logout();
      const data = await res.json().catch(() => ({}));
      // 409: the connection was already gone — forgetting it is still right.
      if (!res.ok && res.status !== 409) throw new Error(data.error || 'Could not disconnect.');
      removeDriveAccount(row.key);
      for (const a of getDriveAccounts()) {
        if ((row.id && a.id === row.id) || (row.email && a.email === row.email)) {
          removeDriveAccount(a.key);
        }
      }
      if (row.id && row.id === activeId) setActiveId('');
      setNotice(`${label} disconnected.`);
      refreshLocal();
      if (all) loadAll();
    } catch (err) {
      setError(err?.message || 'Could not disconnect.');
    } finally {
      setBusy('');
    }
  };

  if (!ready) return null;

  // Everyone's Drives when the server list is available, plus any Drive in
  // this browser it does not know (e.g. connected before MongoDB).
  let accountRows;
  if (all) {
    const known = new Set(all.map((a) => a.email));
    accountRows = [
      ...all,
      ...local.filter((a) => !a.email || !known.has(a.email)),
    ];
  } else {
    accountRows = local;
  }
  const isOn = (r) =>
    r.shared ? !activeKey : r.key === activeKey || Boolean(r.id && r.id === activeId);

  const rows = [
    ...(shared ? [{ key: '', shared: true }] : []),
    ...accountRows.map((a) => ({ ...a, shared: false })),
  ];
  const nothingOn = rows.length > 0 && !rows.some(isOn);

  return (
    <Shell
      title="Drives"
      actions={
        <span className="muted">
          {accountRows.length} connected{shared ? ' + shared' : ''}
        </span>
      }
    >
      <div className="drives-page">
        {error && <div className="files-notice">{error}</div>}
        {notice && <div className="drive-success">{notice}</div>}

        <div className="drives-head">
          <div>
            <h2 className="drive-heading">Drives</h2>
            <p className="muted drives-sub">
              {all
                ? 'Everyone who connected a Google Drive or OneDrive to this app. '
                : 'Drives connected in this browser. '}
              One is used at a time — File Share uploads to the one switched on.
            </p>
          </div>
          <div className="drive-actions">
            <Link href="/files" className="button-link">
              Open File Share
            </Link>
            {canConnect && (
              <button
                type="button"
                className="ghost"
                onClick={() => connect('google')}
                disabled={busy === 'connect'}
              >
                {busy === 'connect' ? 'Opening Google…' : '+ Google Drive'}
              </button>
            )}
            {config?.microsoft && (
              <button
                type="button"
                className="ghost"
                onClick={() => connect('onedrive')}
                disabled={busy === 'connect-ms'}
              >
                {busy === 'connect-ms' ? 'Opening Microsoft…' : '+ OneDrive'}
              </button>
            )}
          </div>
        </div>

        {config && (
          <section className="drive-card config-card">
            <h3 className="config-title">Server configuration</h3>
            <dl className="config-list">
              <dt>NEXT_PUBLIC_DEV_PASSCODE</dt>
              <dd>
                {config.devPasscode ? (
                  <>
                    <code>{config.devPasscode}</code>
                    <button
                      type="button"
                      className="linkish"
                      onClick={() => navigator.clipboard?.writeText(config.devPasscode)}
                    >
                      Copy
                    </button>
                  </>
                ) : (
                  <span className="config-bad">✗ not set — add it in Vercel, then redeploy</span>
                )}
              </dd>
              <dt>MONGODB_URI</dt>
              <dd>
                {config.mongo ? (
                  <span className="config-ok">✓ set</span>
                ) : (
                  <span className="config-bad">✗ not set</span>
                )}
              </dd>
              <dt>AUTH_SECRET</dt>
              <dd>
                {config.authSecret ? (
                  <span className="config-ok">✓ set</span>
                ) : (
                  <span className="config-bad">✗ not set — Drive connections cannot be saved</span>
                )}
              </dd>
            </dl>
          </section>
        )}

        {listState === 'passcode' && (
          <form className="drive-card passcode-form" onSubmit={submitPasscode}>
            <label htmlFor="dev-passcode" className="drive-text">
              Enter the dev passcode to see every connected Drive.
            </label>
            <div className="passcode-row">
              <input
                id="dev-passcode"
                type="password"
                autoComplete="off"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="Dev passcode"
              />
              <button type="submit" disabled={!passcode.trim()}>
                Unlock
              </button>
            </div>
            {listMsg && <span className="passcode-error">{listMsg}</span>}
          </form>
        )}
        {listState === 'off' && listMsg && (
          <div className="files-notice">
            Showing this browser’s Drives only. {listMsg}
          </div>
        )}

        {nothingOn && (
          <div className="files-notice">No Drive is switched on. Turn one on to use File Share.</div>
        )}

        {rows.length === 0 ? (
          <section className="drive-card">
            <p className="drive-text">No Google Drive is connected yet.</p>
          </section>
        ) : (
          <ul className="drives-list">
            {rows.map((r) => {
              const on = isOn(r);
              const expired = status[r.key] === 'expired';
              const isOneDrive = r.provider === 'onedrive';
              const title = r.shared
                ? 'Shared Drive'
                : r.name || r.email || (isOneDrive ? 'OneDrive' : 'Google Drive');
              const sub = r.shared ? 'The Drive everyone shares (server account)' : r.email || '';
              const meta = r.shared
                ? ''
                : [
                  r.createdAt && `Connected ${when(r.createdAt)}`,
                  r.lastUsedAt && `last used ${when(r.lastUsedAt)}`,
                ]
                  .filter(Boolean)
                  .join(' · ');
              return (
                <li key={r.key || 'shared'} className={`drives-row${on ? ' on' : ''}`}>
                  <div className="drives-row-top">
                    {r.shared ? (
                      <span className="drive-avatar placeholder">S</span>
                    ) : r.picture ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={r.picture}
                        alt=""
                        className="drive-avatar"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <span className="drive-avatar placeholder">
                        {(title || '?').slice(0, 1).toUpperCase()}
                      </span>
                    )}

                    <div className="drives-who">
                      <div className="drive-name">
                        {title}
                        {!r.shared && (
                          <span className="drive-status">{isOneDrive ? 'OneDrive' : 'Google'}</span>
                        )}
                        {on && <span className="drive-status">In use</span>}
                        {expired && <span className="drive-status bad">Expired</span>}
                      </div>
                      {sub && <div className="muted">{sub}</div>}
                      {meta && <div className="muted drives-meta">{meta}</div>}
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={on}
                      aria-label={`Use ${title}`}
                      className={`switch${on ? ' on' : ''}`}
                      disabled={expired}
                      onClick={() => {
                        // Exactly one Drive is on: switching a connected Drive
                        // off falls back to the shared Drive.
                        if (on && r.shared) return;
                        use(on ? null : r);
                      }}
                    >
                      <span className="switch-knob" />
                    </button>
                  </div>

                  {!expired && <StorageBar account={r.key} compact />}

                  <div className="drives-row-foot">
                    {!r.shared && isOneDrive && (
                      <a href="https://onedrive.live.com/" target="_blank" rel="noreferrer">
                        Open OneDrive ↗
                      </a>
                    )}
                    {!r.shared && !isOneDrive && r.folderId && (
                      <a
                        href={`https://drive.google.com/drive/folders/${r.folderId}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open in Google Drive ↗
                      </a>
                    )}
                    {expired && (isOneDrive ? config?.microsoft : canConnect) && (
                      <button
                        type="button"
                        className="linkish"
                        onClick={() => connect(isOneDrive ? 'onedrive' : 'google')}
                      >
                        Reconnect
                      </button>
                    )}
                    {!r.shared && (
                      <button
                        type="button"
                        className="linkish danger"
                        onClick={() => remove(r)}
                        disabled={busy === r.key}
                      >
                        {busy === r.key ? 'Disconnecting…' : 'Disconnect'}
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Shell>
  );
}
