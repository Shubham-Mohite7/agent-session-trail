import assert from 'node:assert/strict';
import { test } from 'node:test';
import { retryOpen } from '../src/fsutil.js';

test('a Windows open succeeds after two transient sharing failures', async () => {
  let calls = 0;
  const result = await retryOpen(async () => {
    calls++;
    if (calls === 1) throw Object.assign(new Error(), { code: 'EBUSY' });
    if (calls === 2) throw Object.assign(new Error(), { code: 'EPERM' });
    return 'opened';
  }, 'win32');
  assert.equal(result, 'opened');
  assert.equal(calls, 3);
});

test('open retries stop at three attempts and only apply to Windows sharing failures', async () => {
  for (const [platform, code, attempts] of [['win32', 'EBUSY', 3], ['win32', 'ENOENT', 1], ['linux', 'EBUSY', 1], ['darwin', 'EPERM', 1]] as const) {
    const errors: Error[] = [];
    await assert.rejects(retryOpen(async () => {
      const error = Object.assign(new Error(), { code });
      errors.push(error);
      throw error;
    }, platform), (err) => err === errors[attempts - 1]);
    assert.equal(errors.length, attempts);
  }
});
