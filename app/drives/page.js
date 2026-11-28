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
  setActiveDrive,
  removeDriveAccount,
  updateDriveAccount,
} from '../auth';

/**
 * Dev mode only (localStorage.devmode === 'true').
 *
 * Every Google Drive connected in this browser, plus the shared Drive, each
 * with a toggle. Exactly one is in use at a time: turning one on turns the
 * others off, and File Share uploads to that one.
 */
export default function DrivesPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [accounts, setAccounts] = useState([]);
  const [active, setActive] = useState('');
  const [shared, setShared] = useState(false); // shared Drive configured on the server
  const [canConnect, setCanConnect] = useState(true);
  const [status, setStatus] = useState({}); // key -> 'ok' | 'expired'
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState('');

  const logout = useCallback(() => {
    clearAuth();
    router.replace('/');
  }, [router]);

  const refresh = useCallback(() => {
    setAccounts(getDriveAccounts());
    setActive(getDriveAccount());
  }, []);

  // Ask the server about one stored Drive: confirms it still works and fills
  // in the name/email for entries stored before the list existed.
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
          const { email, name, picture, folderId } = data.account;
          updateDriveAccount(key, { email, name, picture, folderId });
          setStatus((s) => ({ ...s, [key]: 'ok' }));
          refresh();
        }
      } catch {
        // offline — leave the row as it is
      }
    },
    [logout, refresh]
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

    refresh();
    check('');
    for (const a of getDriveAccounts()) check(a.key);
  }, [router, refresh, check]);

  const use = (key) => {
    setActiveDrive(key);
    setError('');
    setNotice('');
    refresh();
  };

  const connect = () => {
    if (!isAuthValid()) return logout();
    setBusy('connect');
    window.location.href =
      `/api/google/connect?token=${encodeURIComponent(getToken())}&return=%2Fdrives`;
  };

  const remove = async (a) => {
    const label = a.email || 'this Google Drive';
    if (
      !window.confirm(
        `Disconnect ${label}?\n\nFiles already uploaded stay in that Drive. ` +
          'The app loses access to it.'
      )
    ) {
      return;
    }
    setBusy(a.key);
    setError('');
    setNotice('');
    try {
      const res = await fetch('/api/google/account', {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${getToken()}`, 'X-Drive-Account': a.key },
      });
      if (res.status === 401) return logout();
      const data = await res.json().catch(() => ({}));
      // 409: the connection was already gone — forgetting it is still right.
      if (!res.ok && res.status !== 409) throw new Error(data.error || 'Could not disconnect.');
      removeDriveAccount(a.key);
      setNotice(`${label} disconnected.`);
      refresh();
    } catch (err) {
      setError(err?.message || 'Could not disconnect.');
    } finally {
      setBusy('');
    }
  };

  if (!ready) return null;

  const rows = [
    ...(shared ? [{ key: '', shared: true }] : []),
    ...accounts.map((a) => ({ ...a, shared: false })),
  ];
  const nothingOn = !rows.some((r) => r.key === active);

  return (
    <Shell
      title="Drives"
      actions={
        <span className="muted">
          {accounts.length} connected{shared ? ' + shared' : ''}
        </span>
      }
    >
      <div className="drives-page">
        {error && <div className="files-notice">{error}</div>}
        {notice && <div className="drive-success">{notice}</div>}

        <div className="drives-head">
          <div>
            <h2 className="drive-heading">Google Drives</h2>
            <p className="muted drives-sub">
              One Drive is used at a time. File Share uploads to the one switched on.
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
                onClick={connect}
                disabled={busy === 'connect'}
              >
                {busy === 'connect' ? 'Opening Google…' : '+ Connect a Drive'}
              </button>
            )}
          </div>
        </div>

        {nothingOn && rows.length > 0 && (
          <div className="files-notice">No Drive is switched on. Turn one on to use File Share.</div>
        )}

        {rows.length === 0 ? (
          <section className="drive-card">
            <p className="drive-text">No Google Drive is connected in this browser yet.</p>
          </section>
        ) : (
          <ul className="drives-list">
            {rows.map((r) => {
              const on = r.key === active;
              const expired = status[r.key] === 'expired';
              const title = r.shared ? 'Shared Drive' : r.name || r.email || 'Google Drive';
              const sub = r.shared ? 'The Drive everyone shares (server account)' : r.email || '';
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
                        {on && <span className="drive-status">In use</span>}
                        {expired && <span className="drive-status bad">Expired</span>}
                      </div>
                      {sub && <div className="muted">{sub}</div>}
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={on}
                      aria-label={`Use ${title}`}
                      className={`switch${on ? ' on' : ''}`}
                      disabled={expired}
                      onClick={() => {
                        // Exactly one Drive is on: switching the current one
                        // off falls back to the shared Drive.
                        if (on) use(r.shared ? active : '');
                        else use(r.key);
                      }}
                    >
                      <span className="switch-knob" />
                    </button>
                  </div>

                  {!expired && <StorageBar account={r.key} compact />}

                  <div className="drives-row-foot">
                    {!r.shared && r.folderId && (
                      <a
                        href={`https://drive.google.com/drive/folders/${r.folderId}`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Open in Google Drive ↗
                      </a>
                    )}
                    {expired && canConnect && (
                      <button type="button" className="linkish" onClick={connect}>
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
