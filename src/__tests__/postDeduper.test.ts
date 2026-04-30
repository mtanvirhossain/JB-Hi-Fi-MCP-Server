import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildPostFingerprint, shouldSkipDuplicatePost } from '../core/postDeduper.js';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { tmpdir } from 'node:os';

describe('postDeduper', () => {
  let testStateDir: string;

  beforeEach(async () => {
    testStateDir = path.join(tmpdir(), `deduper-test-${Date.now()}-${Math.random()}`);
    await fs.mkdir(testStateDir, { recursive: true });
  });

  afterEach(async () => {
    try {
      await fs.rm(testStateDir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  });

  describe('buildPostFingerprint', () => {
    it('creates consistent fingerprint for same input', () => {
      const input = { environment: 'UAT', systemKey: 'payments', text: 'Hello World' };
      const fp1 = buildPostFingerprint(input);
      const fp2 = buildPostFingerprint(input);
      expect(fp1).toBe(fp2);
    });

    it('differs for different text', () => {
      const fp1 = buildPostFingerprint({ environment: 'UAT', systemKey: 'payments', text: 'Hello' });
      const fp2 = buildPostFingerprint({ environment: 'UAT', systemKey: 'payments', text: 'Goodbye' });
      expect(fp1).not.toBe(fp2);
    });

    it('differs for different environment', () => {
      const fp1 = buildPostFingerprint({ environment: 'DEV', systemKey: 'payments', text: 'Hello' });
      const fp2 = buildPostFingerprint({ environment: 'UAT', systemKey: 'payments', text: 'Hello' });
      expect(fp1).not.toBe(fp2);
    });

    it('differs for different systemKey', () => {
      const fp1 = buildPostFingerprint({ environment: 'UAT', systemKey: 'payments', text: 'Hello' });
      const fp2 = buildPostFingerprint({ environment: 'UAT', systemKey: 'orders', text: 'Hello' });
      expect(fp1).not.toBe(fp2);
    });

    it('is case-insensitive in env/systemKey normalization', () => {
      const input1 = { environment: 'uAt', systemKey: 'PAYMENTS', text: 'Hello' };
      const input2 = { environment: 'UAT', systemKey: 'payments', text: 'Hello' };
      const fp1 = buildPostFingerprint(input1);
      const fp2 = buildPostFingerprint(input2);
      expect(fp1).toBe(fp2);
    });
  });

  describe('shouldSkipDuplicatePost', () => {
    it('returns duplicate=false on first post', async () => {
      const stateFile = path.join(testStateDir, 'state.json');
      const fingerprint = 'test-fingerprint-1';

      const result = await shouldSkipDuplicatePost({
        fingerprint,
        stateFilePath: stateFile,
        windowMinutes: 180,
      });

      expect(result.duplicate).toBe(false);
      expect(result.lastPostedAt).toBeUndefined();
    });

    it('returns duplicate=true on second post within window', async () => {
      const stateFile = path.join(testStateDir, 'state.json');
      const fingerprint = 'test-fingerprint-2';

      const result1 = await shouldSkipDuplicatePost({
        fingerprint,
        stateFilePath: stateFile,
        windowMinutes: 180,
      });
      expect(result1.duplicate).toBe(false);

      const result2 = await shouldSkipDuplicatePost({
        fingerprint,
        stateFilePath: stateFile,
        windowMinutes: 180,
      });
      expect(result2.duplicate).toBe(true);
      expect(result2.lastPostedAt).toBeDefined();
    });

    it('persists state across calls', async () => {
      const stateFile = path.join(testStateDir, 'state.json');
      const fp1 = 'test-fingerprint-3a';
      const fp2 = 'test-fingerprint-3b';

      await shouldSkipDuplicatePost({ fingerprint: fp1, stateFilePath: stateFile, windowMinutes: 180 });
      await shouldSkipDuplicatePost({ fingerprint: fp2, stateFilePath: stateFile, windowMinutes: 180 });

      const result1 = await shouldSkipDuplicatePost({ fingerprint: fp1, stateFilePath: stateFile, windowMinutes: 180 });
      const result2 = await shouldSkipDuplicatePost({ fingerprint: fp2, stateFilePath: stateFile, windowMinutes: 180 });

      expect(result1.duplicate).toBe(true);
      expect(result2.duplicate).toBe(true);
    });

    it('respects minimum window of 1ms', async () => {
      const stateFile = path.join(testStateDir, 'state.json');
      const fingerprint = 'test-fingerprint-4';

      const resultNew = await shouldSkipDuplicatePost({
        fingerprint,
        stateFilePath: stateFile,
        windowMinutes: 180,
      });
      expect(resultNew.duplicate).toBe(false);

      const resultMinWindow = await shouldSkipDuplicatePost({
        fingerprint,
        stateFilePath: stateFile,
        windowMinutes: 0,
      });

      expect(resultMinWindow.duplicate).toBe(true);
    });
  });
});
