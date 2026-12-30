import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

const source = fs.readFileSync(new URL('../src/utils/workspaceAction.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const { nextDialog, rememberAction, resumeAction } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);

test('Google redirect resumes an action once, never on ordinary navigation or after cancellation', () => {
  const store = new Map();
  globalThis.sessionStorage = {
    getItem: key => store.get(key), setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key),
  };
  rememberAction('group');
  assert.equal(resumeAction(true), 'group');
  assert.equal(resumeAction(true), null);
  rememberAction('expense');
  assert.equal(resumeAction(false), null);
  rememberAction('group');
  rememberAction(null);
  assert.equal(resumeAction(true), null);
});

test('Create Group waits for cookie restoration and resumes after sign-in', () => {
  assert.equal(nextDialog('group', true, false, null), null);
  assert.equal(nextDialog('group', false, false, null), 'auth');
  assert.equal(nextDialog('group', false, true, null), null);
  assert.equal(nextDialog('group', false, true, 2), 'group');
  assert.equal(nextDialog(null, false, true, 2), null);
});

test('Record Expense handles first-time setup without opening hidden forms', () => {
  assert.equal(nextDialog('expense', false, true, null), null);
  assert.equal(nextDialog('expense', false, true, 0), 'group');
  assert.equal(nextDialog('expense', false, true, 1), 'members');
  assert.equal(nextDialog('expense', false, true, 2), 'expense');
});
