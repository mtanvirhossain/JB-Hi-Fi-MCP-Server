import { createAuditId, maskSecrets } from './security.js';

type LogLevel = 'info' | 'warn' | 'error';

function write(level: LogLevel, message: string, meta?: unknown) {
  const payload = {
    eventId: createAuditId(),
    timestamp: new Date().toISOString(),
    level,
    message: maskSecrets(message),
    ...(meta === undefined ? {} : { meta: maskSecrets(JSON.stringify(meta)) }),
  };

  process.stderr.write(`${JSON.stringify(payload)}\n`);
}

export const logger = {
  info(message: string, meta?: unknown) {
    write('info', message, meta);
  },
  warn(message: string, meta?: unknown) {
    write('warn', message, meta);
  },
  error(message: string, meta?: unknown) {
    write('error', message, meta);
  },
};
