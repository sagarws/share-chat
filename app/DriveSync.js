'use client';

import { useEffect } from 'react';
import { isAuthValid, getToken, getDriveAccounts, replaceDriveKey } from './auth';

const APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION || '';
const SYNC_KEY = 'drive-sync-version';

/**
 * Runs once per app version in every signed-in browser.
 *
 * Sends the Drive keys this browser holds to /api/google/sync, which writes
 * any connection MongoDB does not have yet (e.g. from before MongoDB was
 * added) and returns database keys to replace old token-carrying ones. That
 * is how people who connected earlier show up on the Drives page without
 * reconnecting.
 */
export default function DriveSync() {
  useEffect(() => {
    if (!isAuthValid()) return;

    let done = '';
    try {
      done = window.localStorage.getItem(SYNC_KEY) || '';
    } catch {
      return; // storage disabled — there are no stored keys either
    }
    if (done === APP_VERSION) return;

    const keys = getDriveAccounts().map((a) => a.key);
    const markDone = () => {
      try {
        window.localStorage.setItem(SYNC_KEY, APP_VERSION);
      } catch {
        // ignore
      }
    };
    if (!keys.length) {
      markDone();
      return;
    }

    (async () => {
      try {
        const res = await fetch('/api/google/sync', {
          method: 'POST',
          headers: { Authorization: `Bearer ${getToken()}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ keys }),
        });
        const data = await res.json().catch(() => ({}));
        // Not done: no database yet, or it failed — try again next launch.
        if (!res.ok || !data.ok || data.skipped) return;
        for (const r of data.results || []) {
          if (r.status === 'migrated' && r.newKey) {
            replaceDriveKey(r.key, r.newKey, r.id ? { id: r.id } : {});
          }
        }
        markDone();
      } catch {
        // offline — try again next launch
      }
    })();
  }, []);

  return null;
}
