import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { serializeSessionDir, deserializeSessionDir } from '../src/supabase-sessions.mjs';

describe('supabase-sessions serialization', () => {
  it('round-trips session files and skips path traversal filenames', async () => {
    const srcDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-sess-src-'));
    const dstDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-sess-dst-'));

    try {
      await fs.writeFile(path.join(srcDir, 'creds.json'), '{"me":{"id":"919606098141"}}', 'utf8');
      await fs.writeFile(path.join(srcDir, '.meta.json'), '{"sessionId":"test_1"}', 'utf8');

      const files = await serializeSessionDir(srcDir);
      assert.ok(files['creds.json']);
      assert.ok(files['.meta.json']);

      const written = await deserializeSessionDir(dstDir, {
        ...files,
        '../evil.txt': 'aGVsbG8=',
      });
      assert.equal(written, 2);

      const creds = await fs.readFile(path.join(dstDir, 'creds.json'), 'utf8');
      assert.equal(creds, '{"me":{"id":"919606098141"}}');
    } finally {
      await fs.rm(srcDir, { recursive: true, force: true });
      await fs.rm(dstDir, { recursive: true, force: true });
    }
  });
});
