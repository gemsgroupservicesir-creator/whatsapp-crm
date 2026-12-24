import fs from 'node:fs/promises';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';

const BUCKET = 'wa-bridge-sessions';
const pendingTimers = new Map();
let cachedClient = null;
let bucketEnsured = false;

function getSupabaseClient() {
  if (cachedClient !== null) return cachedClient;
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!url || !key) {
    cachedClient = false;
    return false;
  }
  cachedClient = createClient(url, key);
  return cachedClient;
}

async function ensureBucket(sb) {
  if (bucketEnsured) return true;
  const { data: buckets } = await sb.storage.listBuckets();
  const exists = Array.isArray(buckets) && buckets.some((b) => b.name === BUCKET);
  if (!exists) {
    const { error } = await sb.storage.createBucket(BUCKET, { public: false });
    if (error && !String(error.message || '').toLowerCase().includes('already exists')) {
      console.warn('[wa-bridge] Could not create session backup bucket:', error.message);
      return false;
    }
  }
  bucketEnsured = true;
  return true;
}

export async function serializeSessionDir(sessionDir) {
  const entries = await fs.readdir(sessionDir, { withFileTypes: true }).catch(() => []);
  const files = {};
  for (const ent of entries) {
    if (!ent.isFile()) continue;
    const fullPath = path.join(sessionDir, ent.name);
    const buf = await fs.readFile(fullPath).catch(() => null);
    if (buf) {
      files[ent.name] = buf.toString('base64');
    }
  }
  return files;
}

export async function deserializeSessionDir(sessionDir, files) {
  if (!files || typeof files !== 'object') return 0;
  await fs.mkdir(sessionDir, { recursive: true });
  let count = 0;
  for (const [name, b64] of Object.entries(files)) {
    if (!name || name.includes('/') || name.includes('\\') || name === '..' || name === '.') {
      continue;
    }
    if (typeof b64 !== 'string') continue;
    await fs.writeFile(path.join(sessionDir, name), Buffer.from(b64, 'base64'));
    count++;
  }
  return count;
}

export async function backupSessionNow(sessionId, sessionDir) {
  const sb = getSupabaseClient();
  if (!sb) return false;
  try {
    const ok = await ensureBucket(sb);
    if (!ok) return false;
    const files = await serializeSessionDir(sessionDir);
    if (!files['creds.json']) return false;
    const payload = JSON.stringify({
      sessionId,
      updatedAt: new Date().toISOString(),
      files,
    });
    const { error } = await sb.storage
      .from(BUCKET)
      .upload(`${sessionId}.json`, Buffer.from(payload, 'utf8'), {
        contentType: 'application/json',
        upsert: true,
      });
    if (error) {
      console.warn(`[wa-bridge] Session backup failed (${sessionId}):`, error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn(`[wa-bridge] Session backup error (${sessionId}):`, err?.message || err);
    return false;
  }
}

export function scheduleSessionBackup(sessionId, sessionDir, delayMs = 1500) {
  if (!getSupabaseClient()) return;
  const prev = pendingTimers.get(sessionId);
  if (prev) clearTimeout(prev);
  const timer = setTimeout(() => {
    pendingTimers.delete(sessionId);
    void backupSessionNow(sessionId, sessionDir);
  }, delayMs);
  pendingTimers.set(sessionId, timer);
}

export async function deleteSessionBackup(sessionId) {
  const prev = pendingTimers.get(sessionId);
  if (prev) {
    clearTimeout(prev);
    pendingTimers.delete(sessionId);
  }
  const sb = getSupabaseClient();
  if (!sb) return;
  try {
    await sb.storage.from(BUCKET).remove([`${sessionId}.json`]);
  } catch {
    // Non-fatal
  }
}

export async function restoreAllSessionsFromSupabase(sessionsDir) {
  const sb = getSupabaseClient();
  if (!sb) return 0;
  try {
    const ok = await ensureBucket(sb);
    if (!ok) return 0;
    const { data: items, error } = await sb.storage.from(BUCKET).list('', { limit: 100 });
    if (error || !Array.isArray(items)) return 0;

    let restored = 0;
    for (const item of items) {
      if (!item?.name?.endsWith('.json')) continue;
      const sessionId = item.name.slice(0, -5);
      if (!sessionId) continue;

      const targetDir = path.join(sessionsDir, sessionId);
      const hasLocalCreds = await fs
        .access(path.join(targetDir, 'creds.json'))
        .then(() => true)
        .catch(() => false);
      if (hasLocalCreds) continue;

      const { data: blob, error: dlErr } = await sb.storage.from(BUCKET).download(item.name);
      if (dlErr || !blob) continue;

      const rawText = await blob.text();
      const parsed = JSON.parse(rawText);
      const count = await deserializeSessionDir(targetDir, parsed?.files);
      if (count > 0) {
        restored++;
        console.log(`[wa-bridge] Restored session ${sessionId} (${count} files) from Supabase backup`);
      }
    }
    return restored;
  } catch (err) {
    console.warn('[wa-bridge] Failed restoring sessions from Supabase:', err?.message || err);
    return 0;
  }
}
