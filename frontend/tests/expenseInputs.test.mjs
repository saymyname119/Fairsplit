import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

async function loadUtility(name) {
  const source = fs.readFileSync(new URL(`../src/utils/${name}.ts`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  });
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
}
const { inputUnits, readSplit } = await loadUtility('expenseInputs');
const { formatMoney } = await loadUtility('currency');
const ids = ['a', 'b', 'c'];

test('four-place payments keep their value and reject unsupported precision', () => {
  assert.equal(inputUnits(0.0001), 1);
  assert.equal(inputUnits(0.005), 50);
  assert.equal(inputUnits(0.00001), null);
  assert.equal(inputUnits(-1), null);
  assert.equal(inputUnits(Infinity), null);
  assert.notEqual(formatMoney(0.0001), formatMoney(0));
  assert.notEqual(formatMoney(0.005), formatMoney(0.01));
});

test('share weights default to one, but clearing a weight requires an explicit replacement', () => {
  assert.deepEqual(readSplit('SHARE', ids, {}, 30).splits.map(s => s.share), [1, 1, 1]);
  assert.match(readSplit('SHARE', ids, { c: '' }, 30).error, /each share/);
  const two = readSplit('SHARE', ids, { b: '2', c: '0' }, 30);
  assert.equal(two.error, '');
  assert.deepEqual(two.splits, [{ user_id: 'a', share: 1 }, { user_id: 'b', share: 2 }]);
  assert.match(readSplit('SHARE', ids, { a: '0', b: '0' }, 30).error, /two participants/);
});

test('exact totals use integer units and fail even a one-unit discrepancy', () => {
  const values = { a: '0.10', b: '0.20' };
  const correct = readSplit('EXACT', ids, values, 0.3);
  assert.equal(correct.total, 0.3);
  assert.equal(correct.error, '');
  assert.deepEqual(correct.splits, [{ user_id: 'a', amount: 0.1 }, { user_id: 'b', amount: 0.2 }]);
  assert.match(readSplit('EXACT', ids, values, 0.3001).error, /expense total/);
  assert.match(readSplit('EXACT', ids, { ...values, c: '-0.2' }, 0.1).error, /nonnegative/);
});

test('percent totals show and reject 99.9999%, then accept 100%', () => {
  const values = { a: '33.3333', b: '33.3333', c: '33.3333' };
  const short = readSplit('PERCENTAGE', ids, values, 5);
  assert.equal(short.total, 99.9999);
  assert.match(short.error, /100%/);
  const correct = readSplit('PERCENTAGE', ids, { ...values, c: '33.3334' }, 5);
  assert.equal(correct.error, '');
  assert.equal(correct.total, 100);
  assert.equal(correct.splits[2].percentage, 33.3334);
});

test('equal splits submit only selected participants', () => {
  const selected = readSplit('EQUAL', ['c', 'a'], {}, 10);
  assert.equal(selected.error, '');
  assert.deepEqual(selected.splits, [{ user_id: 'c' }, { user_id: 'a' }]);
  assert.match(readSplit('EQUAL', ['a'], {}, 10).error, /two participants/);
});
