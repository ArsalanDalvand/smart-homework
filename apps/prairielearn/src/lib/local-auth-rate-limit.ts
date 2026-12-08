const WINDOW_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 30;
const MAX_ADDRESS_ATTEMPTS = 300;
const MAX_CLIENTS = 10_000;
const attempts = new Map<string, { count: number; resetAt: number }>();
let nextCleanupAt = 0;

/** Per-process protection for password authentication, including invalid challenges. */
export function consumeLocalAuthAttempt(clientAddress: string, identifier: string): number {
  const now = Date.now();
  if (now >= nextCleanupAt) {
    for (const [key, entry] of attempts) {
      if (entry.resetAt <= now) attempts.delete(key);
    }
    nextCleanupAt = now + 60_000;
  }
  const limits = [
    { key: `address:${clientAddress}`, max: MAX_ADDRESS_ATTEMPTS },
    { key: `identity:${clientAddress}:${identifier.trim().toLowerCase()}`, max: MAX_ATTEMPTS },
  ];
  for (const { key, max } of limits) {
    const current = attempts.get(key);
    if (current && current.resetAt > now && current.count >= max) {
      return Math.ceil((current.resetAt - now) / 1000);
    }
  }
  if (attempts.size + limits.filter(({ key }) => !attempts.has(key)).length > MAX_CLIENTS) {
    return Math.ceil(WINDOW_MS / 1000);
  }
  for (const { key } of limits) {
    const current = attempts.get(key);
    if (current && current.resetAt > now) current.count += 1;
    else attempts.set(key, { count: 1, resetAt: now + WINDOW_MS });
  }
  return 0;
}
