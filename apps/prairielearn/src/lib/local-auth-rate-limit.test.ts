import { afterEach, describe, expect, it, vi } from 'vitest';

import { consumeLocalAuthAttempt } from './local-auth-rate-limit.js';

afterEach(() => vi.useRealTimers());

describe('password authentication rate limit', () => {
  it('limits repeated attempts and allows a different client', () => {
    vi.useFakeTimers();
    for (let attempt = 0; attempt < 30; attempt++) {
      expect(consumeLocalAuthAttempt('client-a', 'user-a')).toBe(0);
    }
    expect(consumeLocalAuthAttempt('client-a', 'user-a')).toBe(300);
    expect(consumeLocalAuthAttempt('client-a', 'user-b')).toBe(0);
    expect(consumeLocalAuthAttempt('client-b', 'user-a')).toBe(0);
    vi.advanceTimersByTime(5 * 60 * 1000);
    expect(consumeLocalAuthAttempt('client-a', 'user-a')).toBe(0);
  });
});
