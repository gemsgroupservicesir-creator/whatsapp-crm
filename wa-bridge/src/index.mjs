import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import pino from 'pino';
import QRCode from 'qrcode';
import { Boom } from '@hapi/boom';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import {
  computeCloseTransition,
  normalizePairingPhone,
  shouldReuseActiveRuntime,
} from './session-policy.mjs';
import {
  backupSessionNow,
  deleteSessionBackup,
  restoreAllSessionsFromSupabase,
  scheduleSessionBackup,
} from './supabase-sessions.mjs';

const PORT = Number(process.env.PORT || 3001);
const API_KEY = (process.env.WA_BRIDGE_API_KEY || '').trim();
const DEFAULT_WEBHOOK_URL = (process.env.WA_BRIDGE_WEBHOOK_URL || '').trim();
const SESSIONS_DIR = path.resolve(process.env.SESSIONS_DIR || './sessions');

if (!API_KEY) {
  console.error('[wa-bridge] ERROR: WA_BRIDGE_API_KEY env var is required.');
  process.exit(1);
}

const logger = pino({ level: process.env.LOG_LEVEL || 'warn' });
const app = express();
app.use(express.json({ limit: '15mb' }));

/** @type {Map<string, any>} */
const runtimes = new Map();
/** @type {Map<string, Promise<any>>} */
const sessionStartLocks = new Map();
let cachedWaVersion = null;

async function resolveWaVersion() {
  if (cachedWaVersion) return cachedWaVersion;
  try {
    const { version } = await fetchLatestBaileysVersion();
    cachedWaVersion = version;
    return version;
  } catch {
    return undefined;
  }
}

function sanitizeSessionId(raw) {
  return String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '');
}

function phoneFromJid(jid) {
  if (!jid) return null;
  const userPart = String(jid).split('@')[0].split(':')[0];
  const digits = userPart.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) return null;
  return `+${digits}`;
}

function sessionDirFor(sessionId) {
  return path.join(SESSIONS_DIR, sanitizeSessionId(sessionId));
}

async function readSessionMeta(sessionId) {
  try {
    const raw = await fs.readFile(path.join(sessionDirFor(sessionId), '.meta.json'), 'utf8');
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

async function writeSessionMeta(sessionId, meta) {
  const dir = sessionDirFor(sessionId);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, '.meta.json'),
    JSON.stringify(meta, null, 2),
    'utf8'
  );
}

async function postWebhook(webhookUrl, payload) {
  const target = (webhookUrl || DEFAULT_WEBHOOK_URL || '').trim();
  if (!target) return;
  try {
    const res = await fetch(target, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-bridge-key': API_KEY,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      console.warn(`[wa-bridge] webhook HTTP ${res.status}: ${txt.slice(0, 200)}`);
    }
  } catch (err) {
    console.warn('[wa-bridge] webhook delivery error:', err?.message || err);
  }
}

function serializeRuntime(rt) {
  if (!rt) {
    return {
      status: 'disconnected',
      qrDataUrl: null,
      qrText: null,
      pairingCode: null,
      pairingPhone: null,
      lastPairingAt: null,
      phoneNumber: null,
      pushName: null,
      jid: null,
      connectedAt: null,
      lastQrAt: null,
      lastError: null,
    };
  }
  return {
    sessionId: rt.sessionId,
    status: rt.status,
    qrDataUrl: rt.qrDataUrl,
    qrText: rt.qrText,
    pairingCode: rt.pairingCode ?? null,
    pairingPhone: rt.pairingPhone ?? null,
    lastPairingAt: rt.lastPairingAt ?? null,
    phoneNumber: rt.phoneNumber,
    pushName: rt.pushName,
    jid: rt.jid,
    connectedAt: rt.connectedAt,
    lastQrAt: rt.lastQrAt,
    lastError: rt.lastError,
  };
}

async function closeRuntimeSocket(rt) {
  if (!rt) return;
  rt.intentionallyStopped = true;
  if (rt.reconnectTimer) {
    clearTimeout(rt.reconnectTimer);
    rt.reconnectTimer = null;
  }
  if (rt.sock) {
    try {
      rt.sock.ev.removeAllListeners();
      rt.sock.end(undefined);
    } catch {
      // Ignore close cleanup error
    }
    rt.sock = null;
  }
}

function extractMessageContent(messageObj) {
  if (!messageObj || typeof messageObj !== 'object') return null;

  // Unwrap ephemeral / viewOnce wrappers
  const inner =
    messageObj.ephemeralMessage?.message ||
    messageObj.viewOnceMessage?.message ||
    messageObj.viewOnceMessageV2?.message ||
    messageObj.editedMessage?.message ||
    messageObj;

  if (inner.conversation) {
    return { messageType: 'text', text: inner.conversation };
  }
  if (inner.extendedTextMessage?.text) {
    return { messageType: 'text', text: inner.extendedTextMessage.text };
  }
  if (inner.imageMessage) {
    return {
      messageType: 'image',
      text: inner.imageMessage.caption || '',
      mimeType: inner.imageMessage.mimetype || 'image/jpeg',
      hasMedia: true,
    };
  }
  if (inner.videoMessage) {
    return {
      messageType: 'video',
      text: inner.videoMessage.caption || '',
      mimeType: inner.videoMessage.mimetype || 'video/mp4',
      hasMedia: true,
    };
  }
  if (inner.audioMessage) {
    return {
      messageType: 'audio',
      text: '',
      mimeType: inner.audioMessage.mimetype || 'audio/ogg',
      hasMedia: true,
    };
  }
  if (inner.documentMessage) {
    return {
      messageType: 'document',
      text: inner.documentMessage.caption || inner.documentMessage.fileName || '',
      filename: inner.documentMessage.fileName || 'document',
      mimeType: inner.documentMessage.mimetype || 'application/octet-stream',
      hasMedia: true,
    };
  }
  if (inner.documentWithCaptionMessage?.message?.documentMessage) {
    const doc = inner.documentWithCaptionMessage.message.documentMessage;
    return {
      messageType: 'document',
      text: doc.caption || doc.fileName || '',
      filename: doc.fileName || 'document',
      mimeType: doc.mimetype || 'application/octet-stream',
      hasMedia: true,
    };
  }
  return null;
}

async function resolveRemotePhone(sock, key) {
  const candidates = [key.remoteJidAlt, key.participantAlt, key.senderPn, key.remoteJid];
  for (const cand of candidates) {
    if (typeof cand === 'string' && cand.includes('@s.whatsapp.net')) {
      const p = phoneFromJid(cand);
      if (p) return { phone: p, jid: cand };
    }
  }
  if (
    typeof key.remoteJid === 'string' &&
    key.remoteJid.endsWith('@lid') &&
    sock?.signalRepository?.lidMapping?.getPNForLID
  ) {
    try {
      const pnJid = await sock.signalRepository.lidMapping.getPNForLID(key.remoteJid);
      const p = phoneFromJid(pnJid);
      if (p) return { phone: p, jid: pnJid };
    } catch {
      // Ignore LID lookup errors
    }
  }
  const fallback = phoneFromJid(key.remoteJid);
  return fallback ? { phone: fallback, jid: key.remoteJid } : null;
}

function startOrAttachSession(sessionId, options = {}) {
  const cleanId = sanitizeSessionId(sessionId);
  if (!cleanId) return Promise.reject(new Error('Invalid sessionId'));

  const prev = sessionStartLocks.get(cleanId) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(() => _startOrAttachSessionUnlocked(cleanId, options));
  sessionStartLocks.set(cleanId, next);
  next.finally(() => {
    if (sessionStartLocks.get(cleanId) === next) {
      sessionStartLocks.delete(cleanId);
    }
  });
  return next;
}

async function _startOrAttachSessionUnlocked(cleanId, options = {}) {
  const existingMeta = await readSessionMeta(cleanId);
  const meta = {
    sessionId: cleanId,
    webhookUrl: options.webhookUrl || existingMeta.webhookUrl || DEFAULT_WEBHOOK_URL,
    accountId: options.accountId || existingMeta.accountId || null,
    userId: options.userId || existingMeta.userId || null,
    agentName: options.agentName || existingMeta.agentName || null,
  };
  await writeSessionMeta(cleanId, meta);

  let rt = runtimes.get(cleanId);
  if (shouldReuseActiveRuntime(rt, options)) {
    rt.meta = meta;
    return rt;
  }

  const prevReconnectAttempts =
    options.internalReconnect && rt ? Number(rt.reconnectAttempts || 0) : 0;
  const prevRestartAttempts =
    options.internalReconnect && rt ? Number(rt.restartAttempts || 0) : 0;

  if (rt) {
    await closeRuntimeSocket(rt);
  }

  if (options.forceRestart) {
    const dir = sessionDirFor(cleanId);
    const files = await fs.readdir(dir).catch(() => []);
    for (const f of files) {
      if (f !== '.meta.json') {
        await fs.rm(path.join(dir, f), { recursive: true, force: true }).catch(() => {});
      }
    }
  }

  rt = {
    sessionId: cleanId,
    status: 'connecting',
    qrDataUrl: null,
    qrText: null,
    pairingCode: null,
    pairingPhone: null,
    lastPairingAt: null,
    phoneNumber: null,
    pushName: null,
    jid: null,
    connectedAt: null,
    lastQrAt: null,
    lastError: null,
    hasAccount: false,
    meta,
    sock: null,
    reconnectTimer: null,
    reconnectAttempts: prevReconnectAttempts,
    restartAttempts: prevRestartAttempts,
    intentionallyStopped: false,
  };
  runtimes.set(cleanId, rt);

  const dir = sessionDirFor(cleanId);
  await fs.mkdir(dir, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(dir);
  rt.hasAccount = Boolean(state.creds?.account);
  const version = await resolveWaVersion();

  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: state,
    logger,
    printQRInTerminal: false,
    browser: Browsers.macOS('Chrome'),
    syncFullHistory: false,
    markOnlineOnConnect: false,
    connectTimeoutMs: 45_000,
    defaultQueryTimeoutMs: 30_000,
  });

  rt.sock = sock;
  sock.ev.on('creds.update', async () => {
    if (rt.sock !== sock) return;
    if (state.creds?.account) rt.hasAccount = true;
    await saveCreds();
    scheduleSessionBackup(cleanId, dir);
  });

  sock.ev.on('connection.update', async (update) => {
    if (rt.sock !== sock) return;
    const { connection, lastDisconnect, qr, isNewLogin } = update;
    if (isNewLogin || state.creds?.account) {
      rt.hasAccount = true;
    }

    if (qr) {
      try {
        const isFirstQr = rt.qrText !== qr;
        rt.qrText = qr;
        rt.qrDataUrl = await QRCode.toDataURL(qr, {
          width: 320,
          margin: 2,
          color: { dark: '#0f172a', light: '#ffffff' },
        });
        const prevStatus = rt.status;
        rt.status = 'qr_ready';
        rt.lastQrAt = new Date().toISOString();
        rt.lastError = null;
        if (prevStatus !== 'qr_ready' && isFirstQr) {
          await postWebhook(rt.meta.webhookUrl, {
            event: 'session.status',
            sessionId: cleanId,
            status: 'qr_ready',
          });
        }
      } catch (qrErr) {
        rt.lastError = qrErr?.message || 'QR encoding failed';
      }
    }

    if (connection === 'open') {
      rt.status = 'connected';
      rt.qrDataUrl = null;
      rt.qrText = null;
      rt.pairingCode = null;
      rt.pairingPhone = null;
      rt.lastPairingAt = null;
      rt.hasAccount = true;
      rt.reconnectAttempts = 0;
      rt.restartAttempts = 0;
      rt.lastError = null;
      const rawUserJid = sock.user?.id ? jidNormalizedUser(sock.user.id) : null;
      rt.jid = rawUserJid;
      rt.phoneNumber = phoneFromJid(rawUserJid);
      rt.pushName = sock.user?.name || rt.meta.agentName || null;
      rt.connectedAt = new Date().toISOString();
      console.log(
        `[wa-bridge] Connected session=${cleanId} phone=${rt.phoneNumber} name=${rt.pushName}`
      );
      await postWebhook(rt.meta.webhookUrl, {
        event: 'session.status',
        sessionId: cleanId,
        status: 'connected',
        phoneNumber: rt.phoneNumber,
        pushName: rt.pushName,
        jid: rt.jid,
      });
      void backupSessionNow(cleanId, dir);
    }

    if (connection === 'close') {
      const boomErr = lastDisconnect?.error ? new Boom(lastDisconnect.error) : null;
      const statusCode = boomErr?.output?.statusCode;
      const transition = computeCloseTransition({
        statusCode,
        message: boomErr?.message,
        reconnectAttempts: rt.reconnectAttempts,
        restartAttempts: rt.restartAttempts,
        hasAccount: Boolean(state.creds?.account || rt.hasAccount),
        pairingCode: rt.pairingCode,
      });

      console.warn(
        `[wa-bridge] Closed session=${cleanId} statusCode=${statusCode} action=${transition.action} intentionallyStopped=${rt.intentionallyStopped}`
      );

      // Detach old socket so stale events never overwrite the reconnected socket.
      try {
        sock.ev.removeAllListeners();
      } catch {
        // Ignore cleanup failure
      }
      rt.sock = null;

      if (rt.intentionallyStopped) {
        rt.status = 'disconnected';
        return;
      }

      if (transition.action === 'logout') {
        rt.status = transition.status;
        rt.qrDataUrl = null;
        rt.qrText = null;
        rt.pairingCode = null;
        rt.pairingPhone = null;
        rt.lastPairingAt = null;
        rt.hasAccount = false;
        rt.phoneNumber = null;
        rt.jid = null;
        rt.lastError = transition.lastError;
        rt.reconnectAttempts = 0;
        rt.restartAttempts = 0;
        // Wipe auth creds so next scan/OTP issues cleanly
        const files = await fs.readdir(dir).catch(() => []);
        for (const f of files) {
          if (f !== '.meta.json') {
            await fs.rm(path.join(dir, f), { recursive: true, force: true }).catch(() => {});
          }
        }
        await postWebhook(rt.meta.webhookUrl, {
          event: 'session.status',
          sessionId: cleanId,
          status: 'disconnected',
          lastError: rt.lastError,
        });
        void deleteSessionBackup(cleanId);
        return;
      }

      rt.status = transition.status;
      rt.qrDataUrl = null;
      rt.qrText = null;
      rt.lastError = transition.lastError;
      rt.reconnectAttempts = transition.reconnectAttempts;
      rt.restartAttempts = transition.restartAttempts;

      if (rt.reconnectTimer) clearTimeout(rt.reconnectTimer);
      rt.reconnectTimer = setTimeout(() => {
        rt.reconnectTimer = null;
        if (!rt.intentionallyStopped) {
          void startOrAttachSession(cleanId, {
            ...rt.meta,
            forceRestart: false,
            internalReconnect: true,
          });
        }
      }, transition.delayMs);
    }
  });

  const forwardBridgeMessage = async (m, maxAgeMs = 0) => {
    const remoteJid = m?.key?.remoteJid || '';
    if (
      !remoteJid ||
      remoteJid === 'status@broadcast' ||
      remoteJid.endsWith('@g.us') ||
      remoteJid.endsWith('@newsletter') ||
      remoteJid.endsWith('@broadcast')
    ) {
      return;
    }

    const tsSeconds = Number(m.messageTimestamp || 0);
    if (maxAgeMs > 0 && tsSeconds > 0 && Date.now() - tsSeconds * 1000 > maxAgeMs) {
      return;
    }

    const extracted = extractMessageContent(m.message);
    if (!extracted) return;

    const resolved = await resolveRemotePhone(sock, m.key);
    if (!resolved?.phone) return;

    let mediaBase64 = null;
    if (extracted.hasMedia) {
      try {
        const buf = await downloadMediaMessage(
          m,
          'buffer',
          {},
          {
            logger,
            reuploadRequest: sock.updateMediaMessage,
          }
        );
        if (Buffer.isBuffer(buf) && buf.length > 0 && buf.length <= 6 * 1024 * 1024) {
          mediaBase64 = buf.toString('base64');
        }
      } catch {
        // Forward text/caption metadata even if media download fails
      }
    }

    const timestampIso =
      tsSeconds > 0
        ? new Date(tsSeconds * 1000).toISOString()
        : new Date().toISOString();

    await postWebhook(rt.meta.webhookUrl, {
      event: 'message.upsert',
      sessionId: cleanId,
      messageId: m.key?.id || `qr_${crypto.randomUUID()}`,
      fromMe: Boolean(m.key?.fromMe),
      remoteJid: resolved.jid,
      remotePhone: resolved.phone.replace(/\D/g, ''),
      remoteName: !m.key?.fromMe ? m.pushName || null : null,
      messageType: extracted.messageType,
      contentText: extracted.text || '',
      mediaBase64,
      mediaMimeType: extracted.mimeType || null,
      filename: extracted.filename || null,
      timestamp: timestampIso,
    });
  };

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (rt.sock !== sock) return;
    if ((type !== 'notify' && type !== 'append') || !Array.isArray(messages)) return;

    // For 'append' (reconnect/phone sync), only sync messages from the last 24h
    const maxAgeMs = type === 'append' ? 24 * 60 * 60 * 1000 : 0;

    for (const m of messages) {
      try {
        await forwardBridgeMessage(m, maxAgeMs);
      } catch (err) {
        console.warn('[wa-bridge] messages.upsert item error:', err?.message || err);
      }
    }
  });

  sock.ev.on('messaging-history.set', async ({ messages }) => {
    if (rt.sock !== sock || !Array.isArray(messages) || messages.length === 0) return;
    const cutoffMs = 24 * 60 * 60 * 1000;
    const recent = messages
      .filter((m) => {
        const ts = Number(m?.messageTimestamp || 0);
        return ts > 0 && Date.now() - ts * 1000 <= cutoffMs;
      })
      .slice(-50);

    for (const m of recent) {
      try {
        await forwardBridgeMessage(m, cutoffMs);
      } catch (err) {
        console.warn('[wa-bridge] history item error:', err?.message || err);
      }
    }
  });

  sock.ev.on('messages.update', async (updates) => {
    if (rt.sock !== sock || !Array.isArray(updates)) return;
    for (const u of updates) {
      try {
        const msgId = u?.key?.id;
        const rawStatus = u?.update?.status;
        if (!msgId || typeof rawStatus !== 'number') continue;
        // Baileys WAMessageStatus: 2=SERVER_ACK(sent), 3=DELIVERY_ACK(delivered), 4=READ(read), 5=PLAYED(read)
        const mappedStatus =
          rawStatus >= 4 ? 'read' : rawStatus === 3 ? 'delivered' : rawStatus === 2 ? 'sent' : null;
        if (!mappedStatus) continue;
        await postWebhook(rt.meta.webhookUrl, {
          event: 'message.status',
          sessionId: cleanId,
          messageId: msgId,
          status: mappedStatus,
        });
      } catch (err) {
        console.warn('[wa-bridge] messages.update error:', err?.message || err);
      }
    }
  });

  return rt;
}

function timingSafeKeyCheck(provided, expected) {
  if (!provided || !expected) return false;
  const a = Buffer.from(String(provided), 'utf8');
  const b = Buffer.from(String(expected), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function requireBridgeAuth(req, res, next) {
  const key =
    req.header('x-bridge-key') ||
    req.header('apikey') ||
    req.header('x-api-key') ||
    (req.header('authorization') || '').replace(/^Bearer\s+/i, '').trim();

  if (!timingSafeKeyCheck(key, API_KEY)) {
    return res.status(401).json({ error: 'Unauthorized bridge request' });
  }
  next();
}

app.get('/', (_req, res) => {
  res.json({
    ok: true,
    service: 'wa-bridge',
    message: 'WhatsApp Multi-Agent QR Bridge is running',
    health: '/health',
  });
});

app.get('/health', (_req, res) => {
  let connected = 0;
  for (const rt of runtimes.values()) {
    if (rt.status === 'connected') connected++;
  }
  res.json({
    ok: true,
    service: 'wa-bridge',
    activeSessions: runtimes.size,
    connectedSessions: connected,
    uptimeSeconds: Math.round(process.uptime()),
  });
});

app.post('/sessions/start', requireBridgeAuth, async (req, res) => {
  try {
    const cleanId = sanitizeSessionId(req.body?.sessionId);
    if (!cleanId) {
      return res.status(400).json({ error: 'sessionId is required' });
    }
    const rt = await startOrAttachSession(cleanId, {
      webhookUrl: req.body?.webhookUrl,
      accountId: req.body?.accountId,
      userId: req.body?.userId,
      agentName: req.body?.agentName,
      forceRestart: Boolean(req.body?.forceRestart),
    });

    // Wait briefly (up to 4.5s) if connecting/restarting so QR or open status arrives immediately!
    const deadline = Date.now() + 4500;
    while (Date.now() < deadline) {
      const current = runtimes.get(cleanId) || rt;
      if (
        current.status !== 'connecting' ||
        current.qrDataUrl ||
        current.intentionallyStopped
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    }

    res.json(serializeRuntime(runtimes.get(cleanId) || rt));
  } catch (err) {
    console.error('[wa-bridge] POST /sessions/start failed:', err);
    res.status(500).json({ error: err?.message || 'Failed to start QR session' });
  }
});

app.post('/sessions/pairing-code', requireBridgeAuth, async (req, res) => {
  try {
    const cleanId = sanitizeSessionId(req.body?.sessionId);
    if (!cleanId) {
      return res.status(400).json({ error: 'sessionId is required' });
    }

    const phoneDigits = normalizePairingPhone(req.body?.phoneNumber);
    if (!phoneDigits) {
      return res.status(400).json({
        error:
          'Valid phone number with country code is required (e.g. +919876543210)',
      });
    }

    const existingRt = runtimes.get(cleanId);
    if (existingRt?.status === 'connected' && !req.body?.forceRestart) {
      return res.status(409).json({
        error: `This agent already has WhatsApp connected (${existingRt.phoneNumber || 'active'}). Confirm replace or unlink first.`,
      });
    }

    // Start a fresh unregistered socket so Baileys performs noise handshake & emits pair-device
    const rt = await startOrAttachSession(cleanId, {
      webhookUrl: req.body?.webhookUrl,
      accountId: req.body?.accountId,
      userId: req.body?.userId,
      agentName: req.body?.agentName,
      forceRestart: true,
    });

    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const current = runtimes.get(cleanId) || rt;
      if (current.sock && current.status === 'qr_ready' && current.qrText) {
        break;
      }
      if (
        current.status === 'connected' ||
        current.status === 'disconnected' ||
        current.intentionallyStopped
      ) {
        break;
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    const current = runtimes.get(cleanId) || rt;
    if (!current?.sock || current.status !== 'qr_ready') {
      return res.status(502).json({
        error:
          current?.lastError ||
          'WhatsApp handshake did not become ready for OTP pairing. Please retry.',
      });
    }

    const rawCode = await current.sock.requestPairingCode(phoneDigits);
    current.pairingCode = rawCode;
    current.pairingPhone = phoneDigits;
    current.lastPairingAt = new Date().toISOString();
    current.lastError = null;

    await postWebhook(current.meta?.webhookUrl, {
      event: 'session.status',
      sessionId: cleanId,
      status: current.status,
      pairingCode: rawCode,
      pairingPhone: phoneDigits,
    });

    res.json(serializeRuntime(current));
  } catch (err) {
    const msg = err?.message || 'Failed to request WhatsApp pairing code';
    console.error('[wa-bridge] POST /sessions/pairing-code failed:', err);
    const isRateLimit = /rate|429|overlimit/i.test(msg);
    const isBadReq = /bad-request|invalid|400/i.test(msg);
    const status = isRateLimit ? 429 : isBadReq ? 400 : 502;
    res.status(status).json({
      error: isRateLimit
        ? 'WhatsApp temporarily rate-limited OTP pairing requests for this number. Wait a minute or use QR scan.'
        : msg,
    });
  }
});

app.get('/sessions/:sessionId/status', requireBridgeAuth, async (req, res) => {
  const cleanId = sanitizeSessionId(req.params.sessionId);
  let rt = runtimes.get(cleanId);
  if (!rt) {
    // Check if credentials exist on disk and haven't been attached yet
    const credsPath = path.join(sessionDirFor(cleanId), 'creds.json');
    const hasCreds = await fs
      .access(credsPath)
      .then(() => true)
      .catch(() => false);
    if (hasCreds) {
      rt = await startOrAttachSession(cleanId, { forceRestart: false });
    }
  }
  res.json(serializeRuntime(rt));
});

app.delete('/sessions/:sessionId', requireBridgeAuth, async (req, res) => {
  const cleanId = sanitizeSessionId(req.params.sessionId);
  const rt = runtimes.get(cleanId);
  if (rt) {
    if (rt.sock && rt.status === 'connected') {
      await rt.sock.logout().catch(() => {});
    }
    await closeRuntimeSocket(rt);
    runtimes.delete(cleanId);
  }
  await fs.rm(sessionDirFor(cleanId), { recursive: true, force: true }).catch(() => {});
  res.json({ success: true, sessionId: cleanId });
});

app.post('/messages/send', requireBridgeAuth, async (req, res) => {
  try {
    const cleanId = sanitizeSessionId(req.body?.sessionId);
    const toPhone = String(req.body?.toPhone || '').replace(/\D/g, '');
    const messageType = req.body?.messageType || 'text';
    const text = typeof req.body?.text === 'string' ? req.body.text : '';
    const mediaUrl = typeof req.body?.mediaUrl === 'string' ? req.body.mediaUrl : '';
    const filename = typeof req.body?.filename === 'string' ? req.body.filename : undefined;
    const caption = typeof req.body?.caption === 'string' ? req.body.caption : text;

    if (!cleanId || !toPhone) {
      return res.status(400).json({ error: 'sessionId and toPhone are required' });
    }

    const rt = runtimes.get(cleanId);
    if (!rt || !rt.sock || rt.status !== 'connected') {
      return res.status(409).json({
        error: 'Agent WhatsApp QR session is not connected. Please scan your QR code again.',
      });
    }

    let targetJid = `${toPhone}@s.whatsapp.net`;
    try {
      const check = await rt.sock.onWhatsApp(toPhone);
      if (Array.isArray(check) && check[0]?.jid) {
        targetJid = check[0].jid;
      }
    } catch {
      // Fallback to direct JID
    }

    let content;
    if (messageType === 'image' && mediaUrl) {
      content = { image: { url: mediaUrl }, caption: caption || '' };
    } else if (messageType === 'video' && mediaUrl) {
      content = { video: { url: mediaUrl }, caption: caption || '' };
    } else if (messageType === 'audio' && mediaUrl) {
      content = { audio: { url: mediaUrl }, ptt: false };
    } else if (messageType === 'document' && mediaUrl) {
      content = {
        document: { url: mediaUrl },
        fileName: filename || 'document',
        caption: caption || '',
        mimetype: 'application/octet-stream',
      };
    } else {
      if (!text.trim()) {
        return res.status(400).json({ error: 'Message text cannot be empty' });
      }
      content = { text };
    }

    const sent = await rt.sock.sendMessage(targetJid, content);
    res.json({
      success: true,
      messageId: sent?.key?.id || `qr_${crypto.randomUUID()}`,
      remoteJid: targetJid,
    });
  } catch (err) {
    console.error('[wa-bridge] POST /messages/send error:', err);
    res.status(502).json({ error: err?.message || 'WhatsApp send failed' });
  }
});

async function restoreSavedSessions() {
  await fs.mkdir(SESSIONS_DIR, { recursive: true });
  await restoreAllSessionsFromSupabase(SESSIONS_DIR);
  const entries = await fs.readdir(SESSIONS_DIR, { withFileTypes: true }).catch(() => []);
  for (const ent of entries) {
    if (!ent.isDirectory()) continue;
    const credsPath = path.join(SESSIONS_DIR, ent.name, 'creds.json');
    const hasCreds = await fs
      .access(credsPath)
      .then(() => true)
      .catch(() => false);
    if (hasCreds) {
      console.log(`[wa-bridge] Restoring saved WhatsApp session: ${ent.name}`);
      void startOrAttachSession(ent.name, { forceRestart: false });
    }
  }
}

app.listen(PORT, () => {
  console.log(`[wa-bridge] Listening on http://127.0.0.1:${PORT}`);
  void restoreSavedSessions();
});
