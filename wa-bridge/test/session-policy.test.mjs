import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCloseTransition,
  shouldReuseActiveRuntime,
} from '../src/session-policy.mjs';

describe('shouldReuseActiveRuntime', () => {
  it('reuses connected and qr_ready runtimes on normal start requests', () => {
    assert.equal(shouldReuseActiveRuntime({ status: 'connected', sock: {} }), true);
    assert.equal(shouldReuseActiveRuntime({ status: 'qr_ready', sock: {} }), true);
  });

  it('reuses connecting runtime only when an active socket or timer owns it', () => {
    assert.equal(
      shouldReuseActiveRuntime({ status: 'connecting', sock: {}, reconnectTimer: null }),
      true,
    );
    assert.equal(
      shouldReuseActiveRuntime({ status: 'connecting', sock: null, reconnectTimer: 123 }),
      true,
    );
    assert.equal(
      shouldReuseActiveRuntime({ status: 'connecting', sock: null, reconnectTimer: null }),
      false,
    );
  });

  it('never short-circuits internalReconnect or forceRestart', () => {
    assert.equal(
      shouldReuseActiveRuntime(
        { status: 'connecting', sock: {}, reconnectTimer: null },
        { internalReconnect: true },
      ),
      false,
    );
    assert.equal(
      shouldReuseActiveRuntime(
        { status: 'connected', sock: {} },
        { forceRestart: true },
      ),
      false,
    );
  });
});

describe('computeCloseTransition', () => {
  it('reconnects rapidly without error on 515 restartRequired after QR scan', () => {
    const t1 = computeCloseTransition({
      statusCode: 515,
      message: 'Stream Errored (restart required)',
      reconnectAttempts: 2,
      restartAttempts: 0,
    });
    assert.deepEqual(t1, {
      action: 'reconnect',
      status: 'connecting',
      lastError: null,
      reconnectAttempts: 0,
      restartAttempts: 1,
      delayMs: 200,
    });

    const t3 = computeCloseTransition({
      statusCode: 515,
      message: 'Stream Errored (restart required)',
      restartAttempts: 2,
    });
    assert.equal(t3.delayMs, 3000);
    assert.equal(t3.lastError, null);
  });

  it('wipes and logs out cleanly on 401 loggedOut', () => {
    const t = computeCloseTransition({
      statusCode: 401,
      message: 'Connection Failure',
    });
    assert.equal(t.action, 'logout');
    assert.equal(t.status, 'disconnected');
    assert.equal(t.delayMs, null);
  });

  it('uses bounded exponential-step backoff on non-515 transient errors', () => {
    const t = computeCloseTransition({
      statusCode: 408,
      message: 'Timed Out',
      reconnectAttempts: 1,
    });
    assert.deepEqual(t, {
      action: 'reconnect',
      status: 'connecting',
      lastError: 'Timed Out',
      reconnectAttempts: 2,
      restartAttempts: 0,
      delayMs: 4000,
    });
  });

  it('clears expired pairing session on non-515 close before account registration', () => {
    const t = computeCloseTransition({
      statusCode: 408,
      message: 'QR refs attempts ended',
      hasAccount: false,
      pairingCode: 'ABCD1234',
    });
    assert.equal(t.action, 'logout');
    assert.equal(t.status, 'disconnected');
    assert.equal(t.delayMs, null);
  });
});

import { normalizePairingPhone } from '../src/session-policy.mjs';

describe('normalizePairingPhone', () => {
  it('strips formatting and rejects local zero-prefixed or short numbers', () => {
    assert.equal(normalizePairingPhone('+91 98765-43210'), '919876543210');
    assert.equal(normalizePairingPhone('09876543210'), null);
    assert.equal(normalizePairingPhone('12345'), null);
  });
});
