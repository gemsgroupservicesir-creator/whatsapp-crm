import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';

const ROOT_DIR = import.meta.dirname;
const REPO_ENV_PATH = path.resolve(ROOT_DIR, '../.env.local');
const BRIDGE_ENV_PATH = path.resolve(ROOT_DIR, '.env');

function parseEnv(content) {
  const out = {};
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const k = trimmed.slice(0, eq).trim();
    let v = trimmed.slice(eq + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[k] = v;
  }
  return out;
}

function encryptGcm(text, encryptionKeyHex) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(
    'aes-256-gcm',
    Buffer.from(encryptionKeyHex, 'hex'),
    iv
  );
  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${encrypted}:${tag.toString('hex')}`;
}

async function ensureBridgeEnv(webhookUrl) {
  let existing = {};
  try {
    existing = parseEnv(await fs.readFile(BRIDGE_ENV_PATH, 'utf8'));
  } catch {
    // No .env yet
  }
  const apiKey =
    existing.WA_BRIDGE_API_KEY && !existing.WA_BRIDGE_API_KEY.startsWith('change-this')
      ? existing.WA_BRIDGE_API_KEY
      : crypto.randomBytes(24).toString('hex');
  const port = existing.PORT || '3001';

  await fs.writeFile(
    BRIDGE_ENV_PATH,
    [
      `PORT=${port}`,
      `WA_BRIDGE_API_KEY=${apiKey}`,
      `WA_BRIDGE_WEBHOOK_URL=${webhookUrl}`,
      `SESSIONS_DIR=./sessions`,
      '',
    ].join('\n'),
    'utf8'
  );
  return { port, apiKey, webhookUrl };
}

async function syncBridgeUrlToSupabase(repoEnv, bridgeUrl, apiKey) {
  const supabaseUrl = repoEnv.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = repoEnv.SUPABASE_SERVICE_ROLE_KEY;
  const encryptionKey = repoEnv.ENCRYPTION_KEY;

  if (!supabaseUrl || !serviceKey || !encryptionKey) {
    console.warn(
      '[tunnel] Skipping Supabase auto-sync: missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY / ENCRYPTION_KEY in ../.env.local'
    );
    return;
  }

  const supabase = createClient(supabaseUrl, serviceKey);
  const { data: accounts, error: accErr } = await supabase
    .from('accounts')
    .select('id, owner_user_id');

  if (accErr || !accounts?.length) {
    console.warn('[tunnel] No CRM accounts found to update:', accErr?.message);
    return;
  }

  const payload = {
    bridgeUrl,
    encryptedApiKey: encryptGcm(apiKey, encryptionKey),
    provider: 'baileys-bridge',
    defaultChannel: 'agent_qr',
    updatedAt: new Date().toISOString(),
  };

  for (const acc of accounts) {
    const { data: existing } = await supabase
      .from('custom_fields')
      .select('id')
      .eq('account_id', acc.id)
      .eq('field_name', '__wa_bridge_config__')
      .maybeSingle();

    if (existing?.id) {
      await supabase
        .from('custom_fields')
        .update({ field_options: payload })
        .eq('id', existing.id);
    } else {
      await supabase.from('custom_fields').insert({
        account_id: acc.id,
        user_id: acc.owner_user_id,
        field_name: '__wa_bridge_config__',
        field_type: 'json',
        field_options: payload,
      });
    }
    console.log(`[tunnel] Auto-configured CRM workspace ${acc.id} -> ${bridgeUrl}`);
  }
}

async function main() {
  let repoEnv = {};
  try {
    repoEnv = parseEnv(await fs.readFile(REPO_ENV_PATH, 'utf8'));
  } catch {
    // Optional if deploying outside repo
  }

  const siteUrl = (
    process.env.CRM_PUBLIC_URL ||
    repoEnv.NEXT_PUBLIC_SITE_URL ||
    'https://whatsapp-crm-beta-seven.vercel.app'
  )
    .trim()
    .replace(/\/+$/, '');
  const effectiveSiteUrl = siteUrl.includes('localhost')
    ? 'https://whatsapp-crm-beta-seven.vercel.app'
    : siteUrl;
  const webhookUrl = `${effectiveSiteUrl}/api/whatsapp/bridge/webhook`;

  const { port, apiKey } = await ensureBridgeEnv(webhookUrl);

  const cfBin = await fs
    .access('/opt/homebrew/bin/cloudflared')
    .then(() => '/opt/homebrew/bin/cloudflared')
    .catch(() => 'cloudflared');

  let bridgeProc = null;
  let cfProc = null;
  let shuttingDown = false;
  let currentPublicUrl = null;
  let consecutivePublicFailures = 0;
  let restartingTunnel = false;

  const launchBridge = () => {
    if (shuttingDown) return;
    console.log(`[tunnel] Starting wa-bridge on port ${port} (webhook -> ${webhookUrl})`);
    bridgeProc = spawn(process.execPath, ['src/index.mjs'], {
      cwd: ROOT_DIR,
      env: {
        ...process.env,
        PORT: port,
        WA_BRIDGE_API_KEY: apiKey,
        WA_BRIDGE_WEBHOOK_URL: webhookUrl,
        SESSIONS_DIR: './sessions',
      },
      stdio: 'inherit',
    });

    bridgeProc.on('exit', (code) => {
      if (shuttingDown) return;
      console.error(`[tunnel] wa-bridge exited with code ${code}; restarting in 3s...`);
      setTimeout(launchBridge, 3000);
    });
  };

  const restartTunnel = (reason) => {
    if (shuttingDown || restartingTunnel) return;
    restartingTunnel = true;
    currentPublicUrl = null;
    consecutivePublicFailures = 0;
    console.warn(`[tunnel] Restarting cloudflared (${reason})...`);
    try {
      cfProc?.kill('SIGTERM');
    } catch {
      // ignore
    }
    setTimeout(() => {
      restartingTunnel = false;
      launchTunnel();
    }, 2000);
  };

  const launchTunnel = () => {
    if (shuttingDown) return;
    console.log(`[tunnel] Launching ${cfBin} quick tunnel (http2, ipv4)...`);
    cfProc = spawn(
      cfBin,
      [
        'tunnel',
        '--url',
        `http://127.0.0.1:${port}`,
        '--protocol',
        'http2',
        '--edge-ip-version',
        '4',
        '--no-autoupdate',
      ],
      {
        cwd: ROOT_DIR,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    let syncedForProcess = false;
    const startupWatchdog = setTimeout(() => {
      if (!syncedForProcess && !shuttingDown) {
        restartTunnel('no tunnel URL received within 30s');
      }
    }, 30000);

    const handleCfOutput = async (chunk) => {
      const str = chunk.toString('utf8');
      process.stdout.write(str);

      if (
        str.includes('Unauthorized: Tunnel not found') ||
        str.includes('failed to request quick Tunnel') ||
        str.includes('failed to unmarshal quick tunnel')
      ) {
        clearTimeout(startupWatchdog);
        restartTunnel('cloudflared tunnel invalidated by edge');
        return;
      }

      const match = str.match(
        /https:\/\/(?!api\.trycloudflare\.com)[a-z0-9-]+\.trycloudflare\.com/i
      );
      if (match && !syncedForProcess) {
        syncedForProcess = true;
        clearTimeout(startupWatchdog);
        const publicUrl = match[0];
        currentPublicUrl = publicUrl;
        consecutivePublicFailures = 0;
        console.log(`\n[tunnel] Live HTTPS Bridge URL: ${publicUrl}`);
        await syncBridgeUrlToSupabase(repoEnv, publicUrl, apiKey);
        console.log('[tunnel] Agents can now scan their WhatsApp QR in CRM Inbox!\n');
      }
    };

    const procRef = cfProc;
    procRef.stdout.on('data', (d) => void handleCfOutput(d));
    procRef.stderr.on('data', (d) => void handleCfOutput(d));
    procRef.on('exit', (code) => {
      clearTimeout(startupWatchdog);
      if (shuttingDown || restartingTunnel || cfProc !== procRef) return;
      console.warn(`[tunnel] cloudflared exited (${code}); restarting in 3s...`);
      currentPublicUrl = null;
      setTimeout(launchTunnel, 3000);
    });
  };

  launchBridge();
  launchTunnel();

  // Active 24/7 health monitor: verifies public HTTPS tunnel stays reachable
  const healthInterval = setInterval(async () => {
    if (shuttingDown || !currentPublicUrl || restartingTunnel) return;
    try {
      const res = await fetch(`${currentPublicUrl}/health`, {
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) {
        consecutivePublicFailures = 0;
      } else {
        consecutivePublicFailures++;
        console.warn(
          `[tunnel] Public health check HTTP ${res.status} (${consecutivePublicFailures}/3)`
        );
      }
    } catch (err) {
      consecutivePublicFailures++;
      console.warn(
        `[tunnel] Public health check failed (${consecutivePublicFailures}/3): ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }

    if (consecutivePublicFailures >= 3) {
      restartTunnel('3 consecutive public health check failures');
    }
  }, 45000);

  const shutdown = () => {
    shuttingDown = true;
    clearInterval(healthInterval);
    try {
      cfProc?.kill('SIGTERM');
    } catch {
      // ignore
    }
    try {
      bridgeProc?.kill('SIGTERM');
    } catch {
      // ignore
    }
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main();
