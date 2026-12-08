import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { execute, loadSqlEquiv } from '@prairielearn/postgres';

import * as helperDb from '../tests/helperDb.js';

import { checkUserExists, hashPassword, registerLocalUser, verifyPassword } from './local-auth.js';

const sql = loadSqlEquiv(import.meta.url);

describe('local password storage', () => {
  it('accepts a correct password and rejects incorrect or malformed hashes', async () => {
    const hash = await hashPassword('test-password-123');
    expect(await verifyPassword('test-password-123', hash)).toBe(true);
    expect(await verifyPassword('wrong-password', hash)).toBe(false);
    expect(await verifyPassword('anything', 'salt:zz')).toBe(false);
    expect(await verifyPassword('anything', `${'0'.repeat(32)}:zz`)).toBe(false);
  });
});

describe('local registration consistency', () => {
  beforeAll(helperDb.before);
  afterAll(helperDb.after);

  it('rolls back the user when password insertion fails', async () => {
    await execute(sql.install_password_failure);
    try {
      await expect(
        registerLocalUser({
          name: 'Rollback test',
          email: 'rollback-test@example.com',
          password: 'test-password-123',
        }),
      ).rejects.toThrow();
      expect(await checkUserExists('rollback-test@example.com')).toBe(false);
    } finally {
      await execute(sql.remove_password_failure);
    }
  });

  it('reports a duplicate email for concurrent registrations', async () => {
    const registration = {
      name: 'Concurrency test',
      email: 'concurrent-test@example.com',
      password: 'test-password-123',
    };
    const results = await Promise.allSettled([
      registerLocalUser(registration),
      registerLocalUser(registration),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const failure = results.find((result) => result.status === 'rejected');
    expect(failure).toMatchObject({ status: 'rejected', reason: new Error('EMAIL_EXISTS') });
  });
});
