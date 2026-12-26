const test = require('node:test');
const assert = require('node:assert/strict');
const { computeHealthScore } = require('../src/main/engine');

test('health score: all ok and 0 broken apps => 100', () => {
  const tests = [
    { status: 'ok' },
    { status: 'ok' },
    { status: 'unsupported' },
  ];
  assert.equal(computeHealthScore(tests, 0), 100);
});

test('health score: 2 warns, 1 fail, 2 broken apps => 100 - 10 - 15 - 6 = 69', () => {
  const tests = [
    { status: 'warn' },
    { status: 'warn' },
    { status: 'fail' },
    { status: 'ok' },
  ];
  assert.equal(computeHealthScore(tests, 2), 69);
});

test('health score: broken app penalty capped at 15 and score floors at 0', () => {
  const manyFails = Array.from({ length: 10 }, () => ({ status: 'fail' }));
  assert.equal(computeHealthScore(manyFails, 20), 0);

  // 10 broken apps should only subtract 15 (capped), not 30
  assert.equal(computeHealthScore([], 10), 85);
});
