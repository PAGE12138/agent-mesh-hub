import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canFallbackBeforeExecution } from '../dist/chat/delegation-runner.js';

test('delegation fallback is allowed only before execution and before cancellation', () => {
  assert.equal(canFallbackBeforeExecution(false, false), true);
  assert.equal(canFallbackBeforeExecution(true, false), false);
  assert.equal(canFallbackBeforeExecution(false, true), false);
});
