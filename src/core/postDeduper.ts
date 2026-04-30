import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, resolve } from 'node:path';

type DuplicateGuardState = {
  entries: Record<string, string>;
};

function resolveStateFilePath(filePath: string) {
  return isAbsolute(filePath) ? filePath : resolve(process.cwd(), filePath);
}

async function readState(filePath: string): Promise<DuplicateGuardState> {
  try {
    const raw = await readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<DuplicateGuardState>;
    return {
      entries: typeof parsed.entries === 'object' && parsed.entries ? parsed.entries as Record<string, string> : {},
    };
  } catch {
    return { entries: {} };
  }
}

async function writeState(filePath: string, state: DuplicateGuardState) {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(state, null, 2), 'utf8');
}

export function buildPostFingerprint(input: { environment?: string; systemKey?: string; text: string }) {
  const normalized = [
    input.environment?.trim().toUpperCase() ?? '',
    input.systemKey?.trim().toLowerCase() ?? '',
    input.text.trim(),
  ].join('|');

  return createHash('sha256').update(normalized).digest('hex');
}

export async function shouldSkipDuplicatePost(input: {
  fingerprint: string;
  stateFilePath: string;
  windowMinutes: number;
}) {
  const now = Date.now();
  const stateFilePath = resolveStateFilePath(input.stateFilePath);
  const state = await readState(stateFilePath);
  const windowMs = Math.max(1, input.windowMinutes) * 60 * 1000;

  const cutoff = now - windowMs;
  for (const [key, timestamp] of Object.entries(state.entries)) {
    const at = Date.parse(timestamp);
    if (!Number.isFinite(at) || at < cutoff) {
      delete state.entries[key];
    }
  }

  const previousTimestamp = state.entries[input.fingerprint];
  const previousTime = previousTimestamp ? Date.parse(previousTimestamp) : NaN;
  const isDuplicate = Number.isFinite(previousTime) && previousTime >= cutoff;

  if (!isDuplicate) {
    state.entries[input.fingerprint] = new Date(now).toISOString();
  }

  await writeState(stateFilePath, state);

  return {
    duplicate: isDuplicate,
    lastPostedAt: previousTimestamp,
  };
}
