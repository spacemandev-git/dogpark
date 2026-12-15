/**
 * A JSON-lines logger. Field values under names that look secret (tokens, keys, codes, locations,
 * passphrases, cookies) are replaced before anything is written, so a careless call site cannot
 * leak them into the logs. Text is searched too: an error from a library can quote the address it
 * was calling, token and all.
 */

import type { Logger } from './context.ts';

const SECRET_KEY_RE = /token|secret|password|passphrase|private|key|code|location|latitude|longitude|cookie|authorization|session|ciphertext|plaintext/i;
const MAX_DEPTH = 4;

// A JWT, whole or cut short, wherever it appears.
const JWT_RE = /eyJ[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+){0,2}/g;
// The value of a URL parameter that carries a credential: some clients put `?token=…` in the
// address of a socket they open, and a failed connection's error message quotes the whole address.
const SECRET_PARAM_RE = /([?&](?:[a-z_]*token|code|key|secret|password|verifier|signature)=)[^&\s'"]+/gi;

/** Takes credentials out of a piece of text. */
export function scrubText(text: string): string {
  return text.replace(SECRET_PARAM_RE, '$1[redacted]').replace(JWT_RE, '[redacted]');
}

function redact(value: unknown, depth: number): unknown {
  if (value instanceof Error) {
    // Our own errors' messages are written for people; another library's may quote what it was
    // doing, so both the message and the stack (which repeats it) are searched.
    return { name: value.name, message: scrubText(value.message), stack: value.stack && scrubText(value.stack), cause: redact(value.cause, depth + 1) };
  }
  if (typeof value === 'string') return scrubText(value);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '[…]';
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SECRET_KEY_RE.test(key) ? '[redacted]' : redact(inner, depth + 1);
  }
  return out;
}

export function redactFields(fields: Record<string, unknown> | undefined): Record<string, unknown> {
  return fields ? (redact(fields, 0) as Record<string, unknown>) : {};
}

export interface LoggerOptions {
  /** Where lines go. Defaults to stdout for info and stderr for warnings and errors. */
  write?: (level: 'info' | 'warn' | 'error', line: string) => void;
  /** Drops info lines (tests). */
  quiet?: boolean;
}

export function createLogger(options: LoggerOptions = {}): Logger {
  const write =
    options.write ??
    ((level, line) => {
      if (level === 'info') process.stdout.write(line + '\n');
      else process.stderr.write(line + '\n');
    });
  const emit = (level: 'info' | 'warn' | 'error', message: string, fields?: Record<string, unknown>) => {
    if (options.quiet && level === 'info') return;
    let line: string;
    try {
      line = JSON.stringify({ time: new Date().toISOString(), level, message: scrubText(message), ...redactFields(fields) });
    } catch {
      line = JSON.stringify({ time: new Date().toISOString(), level, message, fields: '[unserializable]' });
    }
    write(level, line);
  };
  return {
    info: (message, fields) => emit('info', message, fields),
    warn: (message, fields) => emit('warn', message, fields),
    error: (message, fields) => emit('error', message, fields),
  };
}

/** A logger that keeps lines in memory, for tests that check what was (not) logged. */
export function createMemoryLogger(): Logger & { lines: string[] } {
  const lines: string[] = [];
  const logger = createLogger({ write: (_level, line) => lines.push(line) });
  return Object.assign(logger, { lines });
}
