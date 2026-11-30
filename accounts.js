const crypto = require('node:crypto');
const { MongoClient } = require('mongodb');
const db = require('./db');

// Connected Google Drive accounts, stored in MongoDB.
//
//   database   MONGODB_DB (default "share-chat")
//   collection drive_accounts
//   document   { _id, sub, provider, email, name, picture, refreshTokenEnc,
//                rootFolderId, createdAt, updatedAt, lastUsedAt }
//
// provider is 'google' or 'onedrive' (missing on older documents = google).
// OneDrive subs are stored as "ms:<id>" so they can never collide with Google's.
//
// MongoDB is the durable store this app otherwise lacks: on Vercel every
// serverless instance has its own throwaway SQLite, and Render wipes it on
// redeploy. Every instance sees the same accounts here, and the dev-mode
// Drives page can list everyone who connected.
//
// The Google refresh token is stored encrypted (AES-256-GCM, key derived from
// AUTH_SECRET) — never in plain text, and never sent to the browser. The
// browser only holds "v3.<account id>.<hmac>", which is useless without this
// database and the secret.
//
// Without MONGODB_URI the app falls back to self-contained "v2" keys that
// carry the encrypted token in the browser (see db.js).
//
// Nothing here connects at import time: `next build` imports every route in
// parallel workers, and module-level I/O breaks the build (see CLAUDE.md).

const COLLECTION = 'drive_accounts';
const KEY_PREFIX = 'v3.';
// Only bump lastUsedAt this often, so every request is not a database write.
const TOUCH_MS = 5 * 60 * 1000;

const isMongoConfigured = () => Boolean((process.env.MONGODB_URI || 'mongodb+srv://sagar:SagarM%40123@cluster0.zsb9419.mongodb.net/?retryWrites=true&w=majority').trim());

// One client per process, kept on globalThis so Next's dev-mode reloads and
// warm serverless invocations reuse the same connection pool.
const collection = async () => {
  if (!isMongoConfigured()) throw new Error('MONGODB_URI is not set.');
  const g = globalThis;
  if (!g.__shareChatMongo) {
    const client = new MongoClient(process.env.MONGODB_URI || "mongodb+srv://sagar:SagarM%40123@cluster0.zsb9419.mongodb.net/?retryWrites=true&w=majority", {
      serverSelectionTimeoutMS: 10_000,
      maxPoolSize: 5,
    });
    g.__shareChatMongo = client
      .connect()
      .then(async (c) => {
        const coll = c.db(process.env.MONGODB_DB || 'share-chat').collection(COLLECTION);
        await coll.createIndex({ sub: 1 }, { unique: true });
        return coll;
      })
      .catch((err) => {
        g.__shareChatMongo = null; // retry on the next request
        throw err;
      });
  }
  return g.__shareChatMongo;
};

// --- encryption ---------------------------------------------------------------

const secret = () => {
  // Must be the same on every instance, or tokens saved by one cannot be read
  // by another. A generated per-instance secret would silently lose them.
  const s = process.env.AUTH_SECRET;
  if (!s) throw new Error('AUTH_SECRET must be set to store Google Drive connections.');
  return s;
};

const cipherKey = () => crypto.createHash('sha256').update(`mongo-token:${secret()}`).digest();

const encrypt = (text) => {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', cipherKey(), iv);
  const enc = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
};

const decrypt = (b64) => {
  try {
    const raw = Buffer.from(b64, 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', cipherKey(), raw.subarray(0, 12));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  } catch {
    return ''; // AUTH_SECRET changed — the user has to reconnect
  }
};

// --- account keys -------------------------------------------------------------

const sign = (id) =>
  crypto.createHmac('sha256', secret()).update(`acct-v3:${id}`).digest('hex');

const keyForId = (id) => `${KEY_PREFIX}${id}.${sign(id)}`;

const idFromKey = (key) => {
  const rest = key.slice(KEY_PREFIX.length);
  const dot = rest.lastIndexOf('.');
  if (dot <= 0) return '';
  const id = rest.slice(0, dot);
  const given = Buffer.from(rest.slice(dot + 1));
  const expected = Buffer.from(sign(id));
  return given.length === expected.length && crypto.timingSafeEqual(given, expected) ? id : '';
};

const toAccount = (doc) =>
  doc && {
    id: doc._id,
    sub: doc.sub,
    provider: doc.provider || 'google',
    email: doc.email || '',
    name: doc.name || '',
    picture: doc.picture || '',
    refreshToken: decrypt(doc.refreshTokenEnc || ''),
    rootFolderId: doc.rootFolderId || '',
    createdAt: doc.createdAt ? new Date(doc.createdAt).getTime() : Date.now(),
  };

/** Create or update the account for a Google user (keyed on `sub`). */
const upsertAccount = async ({ sub, provider, email, name, picture, refreshToken, rootFolderId }) => {
  const coll = await collection();
  const now = new Date();
  const doc = await coll.findOneAndUpdate(
    { sub },
    {
      $set: {
        provider: provider || 'google',
        email: email || '',
        name: name || '',
        picture: picture || '',
        refreshTokenEnc: encrypt(refreshToken),
        rootFolderId: rootFolderId || '',
        updatedAt: now,
        lastUsedAt: now,
      },
      $setOnInsert: { _id: crypto.randomBytes(12).toString('hex'), sub, createdAt: now },
    },
    { upsert: true, returnDocument: 'after' }
  );
  return toAccount(doc);
};

// --- public API ---------------------------------------------------------------

/**
 * Store a freshly connected Google account and return the key the browser
 * keeps. With MongoDB the token lives only in the database; without it, it
 * rides (encrypted) inside the key.
 */
const connectAccount = async (profile) => {
  if (!isMongoConfigured()) {
    const account = { ...db.saveAccount(profile), provider: profile.provider || 'google' };
    return { account, key: db.signAccountKey({ ...account, refreshToken: profile.refreshToken }) };
  }
  const account = await upsertAccount(profile);
  safeLocal(account);
  return { account, key: keyForId(account.id) };
};

/** The account behind a browser's key, or null if it is invalid or gone. */
const accountFromKey = async (key) => {
  if (typeof key !== 'string' || !key) return null;

  if (key.startsWith(KEY_PREFIX)) {
    if (!isMongoConfigured()) return null;
    const id = idFromKey(key);
    if (!id) return null;
    const coll = await collection();
    const doc = await coll.findOne({ _id: id });
    const account = toAccount(doc);
    if (!account?.refreshToken) return null;
    if (!doc.lastUsedAt || Date.now() - new Date(doc.lastUsedAt).getTime() > TOUCH_MS) {
      coll.updateOne({ _id: id }, { $set: { lastUsedAt: new Date() } }).catch(() => { });
    }
    safeLocal(account);
    return account;
  }

  // v2 / legacy keys from before MongoDB. Copy them into MongoDB so the
  // connection shows up on the Drives page. Awaited: on Vercel, work left
  // running after the response is sent may never finish.
  const account = db.accountFromKey(key);
  if (account?.refreshToken && isMongoConfigured()) {
    try {
      const saved = await upsertAccount(account);
      safeLocal(saved);
      return saved;
    } catch {
      // MongoDB unreachable — the old key still works on its own
    }
  }
  return account;
};

/**
 * Launch-time sync of the Drive keys a browser holds.
 *
 * Browsers that connected before MongoDB hold "v2" keys that carry the token
 * themselves, and the database has never seen them. Each one is written to
 * MongoDB and swapped for a "v3" key, so the token leaves the browser and the
 * person shows up on the Drives page.
 *
 * @param {string[]} keys
 * @returns {Promise<Array<{ key: string, status: 'ok'|'migrated'|'invalid', newKey?: string }>>}
 */
const syncKeys = async (keys) => {
  const out = [];
  for (const key of keys) {
    if (key.startsWith(KEY_PREFIX)) {
      const account = await accountFromKey(key).catch(() => undefined);
      // undefined = database error: report nothing, so the browser retries
      if (account === undefined) continue;
      out.push({ key, status: account ? 'ok' : 'invalid' });
      continue;
    }
    const legacy = db.accountFromKey(key);
    if (!legacy?.refreshToken) {
      out.push({ key, status: 'invalid' });
      continue;
    }
    const saved = await upsertAccount(legacy);
    safeLocal(saved);
    out.push({ key, status: 'migrated', newKey: keyForId(saved.id), id: saved.id });
  }
  return out;
};

/** Forget an account (after its token was revoked at Google). */
const removeAccount = async (account) => {
  if (isMongoConfigured()) {
    const coll = await collection();
    await coll.deleteOne({ sub: account.sub });
  }
  try {
    db.removeAccount(account.id);
  } catch {
    // no local row — nothing to remove
  }
};

/**
 * Store a rotated refresh token. Microsoft hands out a new one on every
 * refresh; without saving it the connection eventually stops working.
 * Accounts on self-contained v2 keys (no MongoDB) cannot be updated and keep
 * the token they were issued.
 */
const updateRefreshToken = async (id, refreshToken) => {
  if (!isMongoConfigured() || !id || !refreshToken) return;
  const coll = await collection();
  await coll.updateOne(
    { _id: id },
    { $set: { refreshTokenEnc: encrypt(refreshToken), updatedAt: new Date() } }
  );
};

/** Everyone who connected a Drive, newest first — no tokens. */
const listAccounts = async () => {
  const coll = await collection();
  const docs = await coll
    .find({}, { projection: { refreshTokenEnc: 0 } })
    .sort({ createdAt: -1 })
    .toArray();
  return docs.map((d) => ({
    id: d._id,
    provider: d.provider || 'google',
    email: d.email || '',
    name: d.name || '',
    picture: d.picture || '',
    folderId: d.rootFolderId || '',
    createdAt: d.createdAt ? new Date(d.createdAt).getTime() : null,
    lastUsedAt: d.lastUsedAt ? new Date(d.lastUsedAt).getTime() : null,
    key: keyForId(d._id),
  }));
};

// The per-account folder list and selection still live in this instance's
// SQLite, which needs the account row (without any token) to exist.
const safeLocal = (account) => {
  try {
    db.ensureLocalAccount(account);
  } catch {
    // a conflicting local row is not a reason to fail the request
  }
};

module.exports = {
  isMongoConfigured,
  connectAccount,
  accountFromKey,
  removeAccount,
  listAccounts,
  syncKeys,
  updateRefreshToken,
};
