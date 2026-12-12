export const DISCONNECT_CODES = {
  loggedOut: 401,
  restartRequired: 515,
};

/**
 * Determines whether startOrAttachSession should return the existing runtime
 * instead of tearing down and creating a fresh Baileys socket.
 */
export function shouldReuseActiveRuntime(rt, options = {}) {
  if (!rt || options.forceRestart || options.internalReconnect) {
    return false;
  }
  if (rt.status === 'connected' || rt.status === 'qr_ready') {
    return true;
  }
  // Never short-circuit a 'connecting' runtime unless an active socket or
  // scheduled reconnect timer actually owns it (prevents 515 restart deadlocks).
  return rt.status === 'connecting' && Boolean(rt.sock || rt.reconnectTimer);
}

export function normalizePairingPhone(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15 || digits.startsWith('0')) {
    return null;
  }
  return digits;
}

/**
 * Computes the next session state & reconnect policy after Baileys closes.
 */
export function computeCloseTransition({
  statusCode,
  message,
  reconnectAttempts = 0,
  restartAttempts = 0,
  hasAccount = true,
  pairingCode = null,
}) {
  if (statusCode === DISCONNECT_CODES.loggedOut) {
    return {
      action: 'logout',
      status: 'disconnected',
      lastError: 'Logged out from phone Linked Devices',
      reconnectAttempts: 0,
      restartAttempts: 0,
      delayMs: null,
    };
  }

  if (statusCode === DISCONNECT_CODES.restartRequired) {
    // 515 ("Stream Errored (restart required)") is normal after QR scan / pairing:
    // reconnect rapidly with the saved creds without showing an error banner,
    // backing off only if 515 repeats unexpectedly multiple times in a row.
    const nextRestarts = restartAttempts + 1;
    const delayMs =
      nextRestarts <= 2 ? 200 : Math.min(1000 * nextRestarts, 10_000);
    return {
      action: 'reconnect',
      status: 'connecting',
      lastError: null,
      reconnectAttempts: 0,
      restartAttempts: nextRestarts,
      delayMs,
    };
  }

  if (!hasAccount && pairingCode) {
    return {
      action: 'logout',
      status: 'disconnected',
      lastError: 'Pairing OTP expired or closed — request a new pairing code.',
      reconnectAttempts: 0,
      restartAttempts: 0,
      delayMs: null,
    };
  }

  const nextAttempts = reconnectAttempts + 1;
  return {
    action: 'reconnect',
    status: 'connecting',
    lastError: message || `Connection closed (${statusCode || 'unknown'})`,
    reconnectAttempts: nextAttempts,
    restartAttempts: 0,
    delayMs: Math.min(2000 * nextAttempts, 20_000),
  };
}
