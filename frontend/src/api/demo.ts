import type { ApiClient, Expense, ExpenseHistory, ExpensePreview, Group, GroupMember, HistoryQuery, SettlementTransaction, User } from './client';

export type Workspace = Pick<ApiClient,
  'getGroups' | 'createGroup' | 'getExpenseHistory' | 'createExpense' | 'updateExpense' | 'deleteExpense'
  | 'addMember' | 'removeMember' | 'parseExpense' | 'getSettlementPlan' | 'getBalanceVersion'
  | 'recordSettlement' | 'reverseSettlement' | 'getSettlementHistory' | 'getNotifications'>;

type NewExpense = Parameters<Workspace['createExpense']>[0];
type ExpenseUpdate = Parameters<Workspace['updateExpense']>[2];
type Payment = Awaited<ReturnType<Workspace['getSettlementHistory']>>[number];

type DemoGroup = {
  group: Group;
  expenses: Expense[];
  payments: (Payment & { key: string })[];
  version: number;
};

const DEMO_KEY = 'fairsplit:demo:v1';
const SCALE = 10_000;
export const demoUser: User = { id: 'demo-alex', name: 'Alex', email: 'alex@example.com' };

function units(amount: number) {
  const rounded = Math.round(amount * SCALE);
  if (!Number.isSafeInteger(rounded)) throw new Error('Enter a valid amount.');
  return rounded;
}

function member(user: User, role: GroupMember['role'] = 'member'): GroupMember {
  return { user_id: user.id, user, role, joined_at: new Date().toISOString() };
}

function calculateSplits(expense: NewExpense): Expense['splits'] {
  const total = units(expense.amount);
  if (total <= 0 || expense.splits.length < 2) {
    throw new Error('Enter a positive amount and choose at least two participants.');
  }
  const weights = expense.splits.map(split => {
    switch (expense.split_strategy) {
      case 'EXACT': return units(split.amount ?? 0);
      case 'PERCENTAGE': return units(split.percentage ?? 0);
      case 'SHARE': return units(split.share ?? 0);
      case 'EQUAL': return 1;
    }
  });
  const sum = weights.reduce((left, right) => left + right, 0);
  if (weights.some(value => value < 0) || sum <= 0
    || (expense.split_strategy === 'EXACT' && sum !== total)
    || (expense.split_strategy === 'PERCENTAGE' && sum !== units(100))) {
    throw new Error('Check that the split adds up to the total.');
  }

  if (expense.split_strategy === 'SHARE') {
    // Match the live ledger's largest-remainder rule, including the user ID tie-break.
    const divisor = weights.reduce((acc, weight) => acc + BigInt(weight), 0n);
    const parts = weights.map((weight, index) => {
      const product = BigInt(total) * BigInt(weight);
      return { index, id: expense.splits[index].user_id, amount: Number(product / divisor), rest: product % divisor };
    });
    const remaining = total - parts.reduce((acc, part) => acc + part.amount, 0);
    const ranked = [...parts].sort((a, b) =>
      a.rest === b.rest ? a.id.localeCompare(b.id) : a.rest > b.rest ? -1 : 1);
    for (const part of ranked.slice(0, remaining)) part.amount++;
    return parts.map(part => ({ ...expense.splits[part.index], amount: part.amount / SCALE }));
  }

  let remaining = total;
  return expense.splits.map((split, index) => {
    const owed = index === weights.length - 1
      ? remaining
      : Math.min(remaining, Math.round(total * weights[index] / sum));
    remaining -= owed;
    return { ...split, amount: owed / SCALE };
  });
}

function sampleGroup(): DemoGroup {
  const now = new Date().toISOString();
  const sam = { id: 'demo-sam', name: 'Sam', email: 'sam@example.com' };
  const group: Group = {
    id: 'demo-weekend', name: 'Weekend Trip', currency: 'USD',
    created_by: demoUser.id, created_at: now, members: [member(demoUser, 'admin'), member(sam)],
  };
  const expense: NewExpense = {
    group_id: group.id, description: 'Dinner', amount: 30, currency: group.currency, paid_by_id: demoUser.id,
    split_strategy: 'SHARE', splits: [{ user_id: demoUser.id, share: 1 }, { user_id: sam.id, share: 2 }],
  };
  return {
    group, version: 1, payments: [],
    expenses: [{ ...expense, id: 'demo-dinner', created_at: now, splits: calculateSplits(expense) }],
  };
}

function groupBalances({ group, expenses, payments }: DemoGroup) {
  const balances = new Map(group.members.map(m => [m.user_id, 0]));
  const add = (id: string, delta: number) => balances.set(id, (balances.get(id) ?? 0) + delta);
  for (const expense of expenses) {
    add(expense.paid_by_id, units(expense.amount));
    for (const split of expense.splits) add(split.user_id, -units(split.amount ?? 0));
  }
  for (const payment of payments) {
    const amount = units(Number(payment.amount));
    add(payment.from_user_id, amount);
    add(payment.to_user_id, -amount);
  }
  return balances;
}

function settlementPlan(state: DemoGroup) {
  const byUser = groupBalances(state);
  const debtors = [...byUser].filter(([, amount]) => amount < 0).map(([id, amount]) => ({ id, amount: -amount }));
  const creditors = [...byUser].filter(([, amount]) => amount > 0).map(([id, amount]) => ({ id, amount }));
  const debts: SettlementTransaction[] = [];
  let debtorIndex = 0;
  let creditorIndex = 0;
  while (debtorIndex < debtors.length && creditorIndex < creditors.length) {
    const debtor = debtors[debtorIndex];
    const creditor = creditors[creditorIndex];
    const amount = Math.min(debtor.amount, creditor.amount);
    debts.push({
      from_user_id: debtor.id, to_user_id: creditor.id, from_user_name: debtor.id, to_user_name: creditor.id,
      amount: amount / SCALE, currency: state.group.currency, version: state.version,
    });
    debtor.amount -= amount;
    creditor.amount -= amount;
    if (!debtor.amount) debtorIndex++;
    if (!creditor.amount) creditorIndex++;
  }
  const balances = Object.fromEntries([...byUser].map(([id, amount]) => [id, amount / SCALE]));
  return { balances, debts };
}

export class DemoWorkspace implements Workspace {
  private groups: DemoGroup[] | null = null;

  private load() {
    if (!this.groups) {
      try {
        const saved = sessionStorage.getItem(DEMO_KEY);
        if (saved) this.groups = JSON.parse(saved) as DemoGroup[];
      } catch {
        // The workspace can also run with browser storage disabled.
      }
    }
    return this.groups ??= [sampleGroup()];
  }

  private save() {
    try { sessionStorage.setItem(DEMO_KEY, JSON.stringify(this.load())); }
    catch { /* Keep the in-memory workspace if storage is unavailable. */ }
  }

  reset() {
    this.groups = [sampleGroup()];
    this.save();
  }

  private find(id: string) {
    const state = this.load().find(({ group }) => group.id === id);
    if (!state) throw new Error('Demo group not found.');
    return state;
  }

  private changed(state: DemoGroup) {
    state.version++;
    this.save();
  }

  async getGroups() { return this.load().map(({ group }) => group); }

  async createGroup(name: string, currency: string) {
    const group: Group = {
      id: crypto.randomUUID(), name, currency, created_by: demoUser.id, created_at: new Date().toISOString(),
      members: [member(demoUser, 'admin')],
    };
    this.load().unshift({ group, expenses: [], payments: [], version: 0 });
    this.save();
    return group;
  }

  async getExpenseHistory(id: string, query: HistoryQuery = {}): Promise<ExpenseHistory> {
    const { expenses } = this.find(id);
    const { offset = 0, limit = 50, paidById } = query;
    const search = query.search?.trim().toLowerCase();
    const matches = expenses.filter(row =>
      (!search || row.description.toLowerCase().includes(search))
      && (!paidById || row.paid_by_id === paidById));
    return {
      items: matches.slice(offset, offset + limit),
      totalAmount: expenses.reduce((sum, row) => sum + units(row.amount), 0) / SCALE,
      totalCount: expenses.length, matchingCount: matches.length,
      payerIds: [...new Set(expenses.map(row => row.paid_by_id))],
    };
  }

  async createExpense(input: NewExpense) {
    const state = this.find(input.group_id);
    const expense = { ...input, id: crypto.randomUUID(), created_at: new Date().toISOString(), splits: calculateSplits(input) };
    state.expenses = [expense, ...state.expenses];
    this.changed(state);
    return expense;
  }

  async updateExpense(expenseId: string, groupId: string, updates: ExpenseUpdate) {
    const state = this.find(groupId);
    const old = state.expenses.find(expense => expense.id === expenseId);
    if (!old) throw new Error('Demo expense not found.');
    const expense = { ...old, ...updates };
    if (updates.splits || expense.amount !== old.amount || expense.split_strategy !== old.split_strategy) {
      expense.splits = calculateSplits(expense);
    }
    state.expenses = state.expenses.map(row => row.id === expenseId ? expense : row);
    this.changed(state);
    return expense;
  }

  async deleteExpense(expenseId: string, groupId: string) {
    const state = this.find(groupId);
    state.expenses = state.expenses.filter(expense => expense.id !== expenseId);
    this.changed(state);
  }

  async addMember(groupId: string, name: string, email: string) {
    const state = this.find(groupId);
    const normalized = email.trim().toLowerCase();
    if (state.group.members.some(row => row.user.email === normalized)) {
      throw new Error('This person is already in the demo group.');
    }
    const person = member({ id: crypto.randomUUID(), name, email: normalized });
    state.group = { ...state.group, members: [...state.group.members, person] };
    this.changed(state);
    return state.group;
  }

  async removeMember(groupId: string, userId: string) {
    const state = this.find(groupId);
    if (userId === demoUser.id || (groupBalances(state).get(userId) ?? 0) !== 0) return false;
    state.group = { ...state.group, members: state.group.members.filter(m => m.user_id !== userId) };
    this.changed(state);
    return true;
  }

  async getSettlementPlan(id: string) { return settlementPlan(this.find(id)); }
  async getBalanceVersion(id: string) { return this.find(id).version; }
  async getSettlementHistory(id: string) { return this.find(id).payments; }

  async recordSettlement(groupId: string, payer: string, payee: string, amount: number, _currency: string, version: number, key: string) {
    const state = this.find(groupId);
    const previous = state.payments.find(payment => payment.key === key);
    if (previous) {
      if (!previous.reversal_of && previous.from_user_id === payer && previous.to_user_id === payee
        && units(Number(previous.amount)) === units(amount)) return previous;
      throw new Error('This payment confirmation has already been used.');
    }
    if (state.version !== version) throw new Error('Balances changed. Refresh before recording a payment.');
    const debt = settlementPlan(state).debts.find(row => row.from_user_id === payer && row.to_user_id === payee);
    if (!debt || units(amount) <= 0 || units(amount) > units(debt.amount)) {
      throw new Error('The payment must be within the outstanding amount.');
    }
    const payment = {
      key, id: crypto.randomUUID(), from_user_id: payer, to_user_id: payee,
      amount: String(units(amount) / SCALE), reversal_of: null, recorded_by_id: demoUser.id,
    };
    state.payments = [...state.payments, payment];
    this.changed(state);
    return payment;
  }

  async reverseSettlement(groupId: string, id: string, version: number, key: string) {
    const state = this.find(groupId);
    const previous = state.payments.find(payment => payment.key === key);
    if (previous) {
      if (previous.reversal_of === id) return previous;
      throw new Error('This payment confirmation has already been used.');
    }
    if (state.version !== version) throw new Error('Balances changed. Refresh before reversing a payment.');
    const original = state.payments.find(payment => payment.id === id);
    if (!original || original.reversal_of || state.payments.some(payment => payment.reversal_of === id)) {
      throw new Error('This payment cannot be reversed.');
    }
    const reversal = { ...original, key, id: crypto.randomUUID(), amount: String(-Number(original.amount)), reversal_of: id };
    state.payments = [...state.payments, reversal];
    this.changed(state);
    return reversal;
  }

  async getNotifications(id: string) {
    const { group, payments } = this.find(id);
    return payments.slice(-5).reverse().map(payment => ({
      id: payment.id,
      title: payment.reversal_of ? 'Settlement reversed' : 'Settlement recorded',
      body: `${group.currency} ${Math.abs(Number(payment.amount)).toLocaleString('en-US', {
        minimumFractionDigits: 2, maximumFractionDigits: 4,
      })}`,
    }));
  }

  async parseExpense(groupId: string, text: string): Promise<ExpensePreview> {
    const pattern = /^i paid\s+\$?(\d+(?:\.\d{1,4})?)\s+for\s+(.+?)\s+with\s+(.+?),?\s+split equally[.!]?$/i;
    const match = text.trim().match(pattern);
    if (!match || units(Number(match[1])) <= 0) {
      throw new Error('Try “I paid 30 for dinner with Sam, split equally.”');
    }
    const people = match[3].split(/\s*,\s*|\s+and\s+/i).filter(Boolean);
    const { group } = this.find(groupId);
    const others = people.map(name => group.members
      .find(row => row.user.name.toLowerCase() === name.trim().toLowerCase()));
    if (!others.length || others.some(row => !row)) throw new Error('Use the names of people in this demo group.');
    const users = new Map([[demoUser.id, demoUser]]);
    for (const row of others) if (row) users.set(row.user_id, row.user);
    if (users.size < 2) throw new Error('Choose at least two participants.');
    return {
      amount: match[1], description: match[2], paid_by_id: demoUser.id, paid_by_name: demoUser.name,
      participant_ids: [...users.keys()], participant_names: [...users.values()].map(user => user.name),
      split_type: 'equal', splits: [],
    };
  }
}

export const demoWorkspace = new DemoWorkspace();
