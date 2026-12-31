import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

const source = fs.readFileSync(new URL('../src/api/demo.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
const { DemoWorkspace, demoUser } = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);

beforeEach(() => {
  const store = new Map();
  globalThis.sessionStorage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  globalThis.fetch = () => assert.fail('The demo must not call the live API');
});

test('the demo starts with the sample debt and keeps changes until reset', async () => {
  const demo = new DemoWorkspace();
  const [trip] = await demo.getGroups();
  assert.equal(trip.name, 'Weekend Trip');
  assert.equal((await demo.getSettlementPlan(trip.id)).debts[0].amount, 20);

  const [seed] = (await demo.getExpenseHistory(trip.id)).items;
  await demo.updateExpense(seed.id, trip.id, { amount: 60 });
  const reloaded = new DemoWorkspace();
  assert.equal((await reloaded.getSettlementPlan(trip.id)).debts[0].amount, 40);

  reloaded.reset();
  assert.equal((await new DemoWorkspace().getSettlementPlan(trip.id)).debts[0].amount, 20);
});

test('demo groups support local members, all four splits, editing and deletion', async () => {
  const demo = new DemoWorkspace();
  const group = await demo.createGroup('Practice', 'EUR');
  const populated = await demo.addMember(group.id, 'Jordan', 'jordan@example.com');
  const jordan = populated.members[1].user_id;
  const common = { group_id: group.id, description: 'Lunch', currency: group.currency, amount: 30, paid_by_id: demoUser.id };

  for (const [strategy, allocation, expected] of [
    ['EQUAL', [{}, {}], [15, 15]],
    ['EXACT', [{ amount: 7 }, { amount: 23 }], [7, 23]],
    ['PERCENTAGE', [{ percentage: 25 }, { percentage: 75 }], [7.5, 22.5]],
    ['SHARE', [{ share: 1 }, { share: 2 }], [10, 20]],
  ]) {
    const splits = [{ user_id: demoUser.id, ...allocation[0] }, { user_id: jordan, ...allocation[1] }];
    const saved = await demo.createExpense({ ...common, split_strategy: strategy, splits });
    assert.deepEqual(saved.splits.map(split => split.amount), expected);
    assert.equal(saved.currency, 'EUR');
    assert.equal(await demo.removeMember(group.id, jordan), false);
    await demo.deleteExpense(saved.id, group.id);
  }
  assert.equal((await demo.getExpenseHistory(group.id)).totalCount, 0);
  assert.equal(await demo.removeMember(group.id, jordan), true);
  assert.equal((await demo.getGroups()).find(row => row.id === group.id).members.length, 1);
});

test('demo applies the live remainder rule for tiny expenses and amount-only edits', async () => {
  const demo = new DemoWorkspace();
  const [group] = await demo.getGroups();
  for (const name of ['Jo', 'Pat']) await demo.addMember(group.id, name, name + '@example.com');
  const [updated] = await demo.getGroups();
  for (const strategy of ['EQUAL', 'PERCENTAGE', 'EXACT']) {
    const splits = updated.members.map(({ user_id }) => ({ user_id, percentage: 25, amount: 1 }));
    const saved = await demo.createExpense({
      group_id: group.id, description: 'Tiny', currency: group.currency, paid_by_id: demoUser.id,
      split_strategy: strategy, splits, amount: 4,
    });
    const edited = await demo.updateExpense(saved.id, group.id, { amount: 0.0002 });
    const ordered = [...edited.splits].sort((a, b) => a.user_id.localeCompare(b.user_id));
    assert.deepEqual(ordered.map(s => s.amount), [0, 0, 0.0001, 0.0001]);
  }
});

test('local preview, partial payments, duplicate retries and reversal work', async () => {
  const demo = new DemoWorkspace();
  const [group] = await demo.getGroups();
  const preview = await demo.parseExpense(group.id, 'I paid 30 for lunch with Sam, split equally.');
  assert.equal(preview.description, 'lunch');
  assert.deepEqual(preview.participant_names, ['Alex', 'Sam']);
  assert.equal((await demo.getExpenseHistory(group.id)).totalCount, 1);

  const { debts: [debt] } = await demo.getSettlementPlan(group.id);
  const record = (key) => demo.recordSettlement(group.id, debt.from_user_id, debt.to_user_id, 10, group.currency, debt.version, key);
  const payment = await record('pmt-1');
  assert.equal((await record('pmt-1')).id, payment.id);
  await assert.rejects(record('pmt-2'), /Balances changed/);
  assert.equal((await demo.getSettlementPlan(group.id)).debts[0].amount, 10);

  const version = await demo.getBalanceVersion(group.id);
  const reversed = await demo.reverseSettlement(group.id, payment.id, version, 'reverse-1');
  assert.equal(reversed.reversal_of, payment.id);
  assert.equal((await demo.getSettlementPlan(group.id)).debts[0].amount, 20);
  assert.equal((await demo.getSettlementHistory(group.id)).length, 2);
});

test('older expenses remain searchable and counted without accumulating float errors', async () => {
  const demo = new DemoWorkspace();
  const [trip] = await demo.getGroups();
  const ids = trip.members.map(m => m.user_id);
  for (let i = 0; i < 50; i++) {
    await demo.createExpense({
      group_id: trip.id, currency: trip.currency, description: 'Coffee', amount: 0.1,
      paid_by_id: ids[1], split_strategy: 'EQUAL', splits: ids.map(user_id => ({ user_id })),
    });
  }
  const first = await demo.getExpenseHistory(trip.id);
  assert.equal(first.items.length, 50);
  assert.equal(first.totalCount, 51);
  assert.equal(first.totalAmount, 35);
  const last = await demo.getExpenseHistory(trip.id, { offset: 50 });
  const match = await demo.getExpenseHistory(trip.id, { search: '  DINner ', paidById: ids[0] });
  assert.equal(match.matchingCount, 1);
  assert.deepEqual(match.items, last.items);
  assert.equal(match.totalAmount, 35);
  assert.equal(match.payerIds.length, 2);
});

test('sub-cent payments keep their precision through notifications and reversal', async () => {
  const demo = new DemoWorkspace();
  const [{ id, currency }] = await demo.getGroups();
  const { debts: [debt] } = await demo.getSettlementPlan(id);
  const payment = await demo.recordSettlement(id, debt.from_user_id, debt.to_user_id, 0.005, currency, debt.version, 'tiny');
  assert.equal((await demo.getNotifications(id))[0].body, 'USD 0.005');
  assert.equal((await demo.getSettlementPlan(id)).debts[0].amount, 19.995);
  await demo.reverseSettlement(id, payment.id, await demo.getBalanceVersion(id), 'reverse');
  assert.equal((await demo.getSettlementPlan(id)).debts[0].amount, 20);
});

test('demo share rounding follows the ledger even when participants are reordered', async () => {
  const demo = new DemoWorkspace();
  const [trip] = await demo.getGroups();
  const ids = trip.members.map(m => m.user_id).sort();
  for (const order of [ids, [...ids].reverse()]) {
    const expense = await demo.createExpense({
      group_id: trip.id, description: 'Remainder', currency: trip.currency, paid_by_id: ids[0],
      amount: 1.0001, split_strategy: 'SHARE', splits: order.map(user_id => ({ user_id, share: 1 })),
    });
    const amounts = Object.fromEntries(expense.splits.map(s => [s.user_id, s.amount]));
    assert.equal(amounts[ids[0]], 0.5001);
    assert.equal(amounts[ids[1]], 0.5);
  }
});
