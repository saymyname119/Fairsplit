import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

beforeEach(() => {
  globalThis.window = new EventTarget();
});

async function loadClient() {
  const source = fs.readFileSync(new URL('../src/api/client.ts', import.meta.url), 'utf8');
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  return (await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}#${Math.random()}`)).api;
}

const profile = { id: 'alice', name: 'Alice' };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status });

test('concurrent expired requests share one cookie refresh', async () => {
  let refreshes = 0;
  let renewed = false;
  globalThis.fetch = async (url, options = {}) => {
    assert.equal(new Headers(options.headers).has('Authorization'), false);
    if (url.endsWith('/session/refresh')) {
      refreshes++;
      assert.equal(options.method, 'POST');
      assert.equal(options.body, undefined);
      await new Promise(resolve => setTimeout(resolve, 20));
      renewed = true;
      return json(profile);
    }
    return renewed ? json([]) : json({}, 401);
  };
  const api = await loadClient();
  assert.deepEqual(await Promise.all([api.getNotifications('g'), api.getNotifications('g')]), [[], []]);
  assert.equal(refreshes, 1);
});

test('a rejected refresh signals session expiry', async () => {
  globalThis.fetch = async () => json({}, 401);
  let expired = false;
  window.addEventListener('fairsplit:session-expired', () => { expired = true; });
  const api = await loadClient();
  await assert.rejects(api.getNotifications('g'));
  assert.equal(expired, true);
});

test('logout during renewal prevents retry or a stale expiry event', async () => {
  let release;
  const pendingRefresh = new Promise(resolve => { release = resolve; });
  let start;
  const refreshStarted = new Promise(resolve => { start = resolve; });
  let requests = 0;
  globalThis.fetch = async url => {
    if (url.endsWith('/session/logout')) return new Response(null, { status: 204 });
    if (url.endsWith('/session/refresh')) {
      start();
      await pendingRefresh;
      return json(profile);
    }
    requests++;
    return json({}, 401);
  };
  window.addEventListener('fairsplit:session-expired', () => assert.fail('stale expiry'));
  const api = await loadClient();
  const pending = assert.rejects(api.getNotifications('g'));
  await refreshStarted;
  await api.logout();
  release();
  await pending;
  assert.equal(requests, 1);
});

test('login and restore return the account rather than tokens', async () => {
  globalThis.fetch = async (url, options) => {
    assert.equal(options.method, 'POST');
    assert.ok(url.startsWith('/api/auth/session/'));
    return json(profile);
  };
  const api = await loadClient();
  assert.deepEqual(await api.login('alice@example.com', 'password'), profile);
  assert.deepEqual(await api.restoreSession(), profile);
});

test('a temporary renewal failure keeps the session available for retry', async () => {
  globalThis.fetch = async url => json({}, url.endsWith('/session/refresh') ? 503 : 401);
  window.addEventListener('fairsplit:session-expired', () => assert.fail('unexpected expiry'));
  const api = await loadClient();
  await assert.rejects(api.getNotifications('g'), /temporarily unavailable/);
});

test('failed invitation revocation rejects and reports useful API errors', async () => {
  const api = await loadClient();
  for (const [response, expected] of [
    [json({ message: 'Already accepted' }, 409), /Already accepted/],
    [json({ detail: [{ msg: 'Invalid invitation', input: 'private' }] }, 422), /^Error: Invalid invitation$/],
    [new Response('Service offline', { status: 503 }), /Could not cancel/],
  ]) {
    globalThis.fetch = async (_url, options) => {
      assert.equal(options.method, 'DELETE');
      return response;
    };
    await assert.rejects(api.cancelInvitation('invite'), expected);
  }
  globalThis.fetch = async () => new Response(null, { status: 204 });
  assert.equal(await api.cancelInvitation('invite'), true);
});

test('expense search encodes the query and keeps whole-group totals separate', async () => {
  const api = await loadClient();
  globalThis.fetch = async url => {
    const request = new URL(url, 'https://fairsplit.example');
    assert.equal(request.pathname, '/api/groups/g/expenses/history');
    assert.deepEqual(Object.fromEntries(request.searchParams), {
      offset: '20', limit: '20', paid_by_id: 'bob', search: 'A&B 10%_',
    });
    return json({
      items: [{ id: 'old', amount: '0.0015', split_type: 'equal', splits: [] }],
      total_amount: '100.0015', total_count: 61, matching_count: 21, payer_ids: ['alice', 'bob'],
    });
  };
  const page = await api.getExpenseHistory('g', { offset: 20, limit: 20, paidById: 'bob', search: '  A&B 10%_  ' });
  assert.equal(page.totalAmount, 100.0015);
  assert.equal(page.items[0].amount, 0.0015);
  assert.equal(page.totalCount, 61);
  assert.equal(page.matchingCount, 21);
  assert.deepEqual(page.payerIds, ['alice', 'bob']);
});
