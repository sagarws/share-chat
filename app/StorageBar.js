'use client';

import { useEffect, useState } from 'react';
import { getToken } from './auth';

export const formatBytes = (bytes) => {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (n < 1024 ** 4) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  return `${(n / 1024 ** 4).toFixed(2)} TB`;
};

/**
 * Used / free / total storage of one Google Drive, as a bar.
 *
 * @param {string}  account   that Drive's account key; '' for the shared Drive
 * @param {number}  [refresh] change it to refetch (e.g. after an upload)
 * @param {boolean} [compact] smaller variant for lists
 */
export default function StorageBar({ account = '', refresh = 0, compact = false }) {
  const [quota, setQuota] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    const headers = { Authorization: `Bearer ${getToken()}` };
    if (account) headers['X-Drive-Account'] = account;
    fetch('/api/google/quota', { headers, cache: 'no-store' })
      .then((res) => res.json().catch(() => ({})).then((data) => ({ res, data })))
      .then(({ res, data }) => {
        if (!live) return;
        if (res.ok && data.ok) {
          setQuota(data.quota);
          setFailed(false);
        } else {
          setFailed(true);
        }
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, [account, refresh]);

  // Storage is a nice-to-have: say nothing rather than show a broken bar.
  if (failed) return null;
  if (!quota) {
    return (
      <div className={`storage${compact ? ' compact' : ''}`} aria-busy="true">
        <div className="storage-track" />
        <div className="storage-text muted">Checking storage…</div>
      </div>
    );
  }

  const { usage, limit } = quota;
  const unlimited = !limit;
  const pct = unlimited ? 0 : Math.min(100, (usage / limit) * 100);
  const free = unlimited ? null : Math.max(0, limit - usage);
  const level = pct >= 95 ? ' full' : pct >= 80 ? ' high' : '';

  return (
    <div className={`storage${compact ? ' compact' : ''}`}>
      <div
        className="storage-track"
        role="meter"
        aria-label="Drive storage used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
      >
        <div className={`storage-fill${level}`} style={{ width: `${pct}%` }} />
      </div>
      <div className="storage-text">
        <span>
          <strong>{formatBytes(usage)}</strong> used
        </span>
        {unlimited ? (
          <span className="muted">Unlimited storage</span>
        ) : (
          <>
            <span>
              <strong>{formatBytes(free)}</strong> free
            </span>
            <span className="muted">of {formatBytes(limit)}</span>
          </>
        )}
      </div>
    </div>
  );
}
