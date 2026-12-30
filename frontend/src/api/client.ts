/**
 * frontend/src/api/client.ts
 * FairSplit Production API Client with typed domain interfaces and live FastAPI integration.
 */

export type SplitStrategy = 'EQUAL' | 'EXACT' | 'PERCENTAGE' | 'SHARE';
type ApiSplitType = 'equal' | 'exact' | 'percent' | 'share';

const splitTypes: Record<SplitStrategy, ApiSplitType> = {
  EQUAL: 'equal', EXACT: 'exact', PERCENTAGE: 'percent', SHARE: 'share',
};

export const splitStrategies: Record<ApiSplitType, SplitStrategy> = {
  equal: 'EQUAL', exact: 'EXACT', percent: 'PERCENTAGE', share: 'SHARE',
};

export interface ExpensePreview {
  amount: string; description: string; paid_by_id: string; paid_by_name: string;
  participant_ids: string[]; participant_names: string[];
  split_type: ApiSplitType;
  splits: Array<{ name: string; value: string }>;
}

export interface User {
  id: string;
  name: string;
  email: string;
  phone?: string;
  avatar_url?: string;
  email_verified_at?: string | null;
}

export interface GroupMember {
  user_id: string;
  user: User;
  joined_at: string;
  role: 'admin' | 'member';
}

export interface Group {
  id: string;
  name: string;
  currency: string;
  created_by: string;
  created_at: string;
  members: GroupMember[];
}

interface ApiGroup extends Omit<Group, 'created_by' | 'members'> {
  created_by_id: string;
  members: Array<Omit<GroupMember, 'user'> & { user_name: string; user_email: string }>;
}

function mapGroup({ id, name, currency, created_by_id, created_at, members }: ApiGroup): Group {
  return {
    id, name, currency, created_by: created_by_id, created_at,
    members: members.map(({ user_id, user_name, user_email, joined_at, role }) => ({
      user_id, joined_at, role, user: { id: user_id, name: user_name, email: user_email },
    })),
  };
}

export interface SplitItem {
  user_id: string;
  amount?: number;
  percentage?: number;
  share?: number;
}

export interface Expense {
  id: string;
  group_id: string;
  description: string;
  amount: number;
  currency: string;
  paid_by_id: string;
  paid_by?: User;
  split_strategy: SplitStrategy;
  splits: SplitItem[];
  created_at: string;
}

export interface HistoryQuery {
  offset?: number;
  limit?: number;
  search?: string;
  paidById?: string;
}

export interface ExpenseHistory {
  items: Expense[];
  totalAmount: number;
  totalCount: number;
  matchingCount: number;
  payerIds: string[];
}

interface ApiExpense {
  id: string;
  group_id: string;
  description: string;
  amount: string;
  currency: string;
  paid_by_id: string;
  split_type: ApiSplitType;
  created_at?: string;
  splits: Array<{
    user_id: string; owed_amount: string; percentage: string | null; share?: string | null;
  }>;
}

function mapExpense(expense: ApiExpense): Expense {
  const { id, group_id, description, amount, currency, paid_by_id, split_type, created_at, splits } = expense;
  return {
    id, group_id, description, amount: Number(amount), currency, paid_by_id,
    created_at: created_at || '',
    split_strategy: splitStrategies[split_type],
    splits: splits.map(({ user_id, owed_amount, percentage, share }) => ({
      user_id, amount: Number(owed_amount),
      percentage: percentage == null ? undefined : Number(percentage),
      share: share == null ? undefined : Number(share),
    })),
  };
}

function splitPayload(strategy: SplitStrategy, splits: SplitItem[]) {
  return {
    split_type: splitTypes[strategy],
    participants: splits.map(({ user_id }) => user_id),
    splits: strategy === 'EQUAL' ? undefined : splits.map((split) => ({
      user_id: split.user_id,
      value: strategy === 'SHARE' ? split.share : strategy === 'PERCENTAGE' ? split.percentage : split.amount,
    })),
  };
}

export interface SettlementTransaction {
  version: number;
  from_user_id: string;
  from_user_name: string;
  to_user_id: string;
  to_user_name: string;
  amount: number;
  currency: string;
}

export interface GroupBalances {
  group_id: string;
  currency: string;
  balances: Record<string, number>;
  cached?: boolean;
}

export interface Invitation {
  id: string;
  group_id: string;
  group_name: string;
  invited_by_id: string;
  invited_by_name: string;
  email: string;
  status: 'pending' | 'accepted' | 'expired' | 'cancelled';
  token?: string;
  invite_url?: string;
  email_dispatched?: boolean;
  delivery_status?: string;
  created_at: string;
  expires_at: string;
}

export interface InvitationInfo {
  id: string;
  group_name: string;
  invited_by_name: string;
  status: string;
  is_expired: boolean;
}

export const API_BASE = '/api';

export async function apiError(response: Response, fallback: string): Promise<Error> {
  const body = await response.json().catch(() => null);
  const detail = Array.isArray(body?.detail) ? body.detail[0]?.msg : body?.detail;
  const message = body?.message || detail;
  return new Error(typeof message === 'string' && message.trim() ? message : fallback);
}

export class ApiClient {
  private refreshing: Promise<User | null> | null = null;
  private sessionGeneration = 0;
  private renewalVersion = 0;

  async login(email: string, password: string): Promise<User> {
    return this.signIn('login', {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
  }

  async syncOAuthUser(accessToken: string): Promise<User> {
    return this.signIn('oauth', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
  }

  private async signIn(action: 'login' | 'oauth', options: RequestInit): Promise<User> {
    const response = await fetch(`${API_BASE}/auth/session/${action}`, { ...options, method: 'POST' });
    if (!response.ok) throw await apiError(response, 'Could not sign in. Please try again.');
    const user: User = await response.json();
    this.sessionGeneration++;
    return user;
  }

  async logout(): Promise<void> {
    const response = await fetch(`${API_BASE}/auth/session/logout`, { method: 'POST' });
    if (!response.ok) throw new Error('Could not sign out. Please try again.');
    this.sessionGeneration++;
  }

  restoreSession(): Promise<User | null> {
    if (this.refreshing) return this.refreshing;
    const generation = this.sessionGeneration;
    this.refreshing = (async () => {
      const response = await fetch(`${API_BASE}/auth/session/refresh`, {
        method: 'POST',
        signal: AbortSignal.timeout(25_000),
      }).catch(() => null);
      if (response?.status === 401 || generation !== this.sessionGeneration) return null;
      if (!response?.ok) throw new Error('Session renewal is temporarily unavailable. Please try again.');
      const user: User | null = await response.json();
      if (generation !== this.sessionGeneration) return null;
      if (user) this.renewalVersion++;
      return user;
    })().finally(() => { this.refreshing = null; });
    return this.refreshing;
  }

  private async request(url: string, options: RequestInit = {}): Promise<Response> {
    const generation = this.sessionGeneration;
    const renewal = this.renewalVersion;
    const response = await fetch(url, options);
    if (response.status !== 401 || generation !== this.sessionGeneration) return response;
    const renewed = renewal !== this.renewalVersion || await this.restoreSession();
    if (generation !== this.sessionGeneration) return response;
    if (renewed) {
      const retry = await fetch(url, options);
      if (retry.status !== 401 || generation !== this.sessionGeneration) return retry;
    }
    this.sessionGeneration++;
    window.dispatchEvent(new Event('fairsplit:session-expired'));
    return response;
  }

  async parseExpense(groupId: string, text: string): Promise<ExpensePreview> {
    const response = await this.request(`${API_BASE}/groups/${groupId}/expenses/parse`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (!response.ok) throw await apiError(response, 'Could not parse expense.');
    const data = await response.json();
    return data.preview;
  }

  async getGroups(): Promise<Group[]> {
    const response = await this.request(`${API_BASE}/groups`);
    if (!response.ok) throw new Error('Could not load your groups.');
    return (await response.json() as ApiGroup[]).map(mapGroup);
  }

  async createGroup(name: string, currency: string): Promise<Group> {
    const response = await this.request(`${API_BASE}/groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, currency }),
    });
    if (!response.ok) throw await apiError(response, 'Could not create the group.');
    return mapGroup(await response.json());
  }

  async getExpenseHistory(groupId: string, query: HistoryQuery = {}): Promise<ExpenseHistory> {
    const params = new URLSearchParams();
    if (query.offset) params.set('offset', String(query.offset));
    if (query.limit) params.set('limit', String(query.limit));
    if (query.search?.trim()) params.set('search', query.search.trim());
    if (query.paidById) params.set('paid_by_id', query.paidById);
    const path = `${API_BASE}/groups/${groupId}/expenses/history`;
    const response = await this.request(params.size ? `${path}?${params}` : path);
    if (!response.ok) throw await apiError(response, 'Could not load expenses.');
    const data: {
      items: ApiExpense[]; total_amount: string; total_count: number;
      matching_count: number; payer_ids: string[];
    } = await response.json();
    return {
      items: data.items.map(mapExpense), totalAmount: Number(data.total_amount),
      totalCount: data.total_count, matchingCount: data.matching_count, payerIds: data.payer_ids,
    };
  }

  async createExpense(expense: Omit<Expense, 'id' | 'created_at'>): Promise<Expense> {
    const res = await this.request(`${API_BASE}/groups/${expense.group_id}/expenses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        description: expense.description,
        amount: expense.amount,
        paid_by_id: expense.paid_by_id,
        ...splitPayload(expense.split_strategy, expense.splits),
      }),
    });
    if (!res.ok) throw await apiError(res, 'Failed to create expense.');
    return mapExpense(await res.json());
  }

  async deleteExpense(expenseId: string, groupId: string): Promise<void> {
    const res = await this.request(`${API_BASE}/groups/${groupId}/expenses/${expenseId}`, {
      method: 'DELETE',
    });
    if (!res.ok) throw await apiError(res, 'Failed to delete expense.');
  }

  async updateExpense(expenseId: string, groupId: string, updates: {
    description?: string;
    amount?: number;
    paid_by_id?: string;
    split_strategy?: SplitStrategy;
    splits?: SplitItem[];
  }): Promise<Expense> {
    const res = await this.request(`${API_BASE}/groups/${groupId}/expenses/${expenseId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        description: updates.description,
        amount: updates.amount,
        paid_by_id: updates.paid_by_id,
        ...(updates.split_strategy && updates.splits
          ? splitPayload(updates.split_strategy, updates.splits)
          : {}),
      }),
    });
    if (!res.ok) throw await apiError(res, 'Failed to update expense.');
    return mapExpense(await res.json());
  }

  async getSettlementPlan(groupId: string) {
    const response = await this.request(`${API_BASE}/groups/${groupId}/balances/simplified`);
    if (!response.ok) throw new Error('Could not load group balances.');
    const data: {
      version: number; currency: string; net_by_user: Record<string, string>;
      simplified: Array<{ from_user_id: string; to_user_id: string; amount: string }>;
    } = await response.json();
    const balances = Object.fromEntries(Object.entries(data.net_by_user).map(([id, net]) => [id, Number(net)]));
    const debts: SettlementTransaction[] = data.simplified.map((payment) => ({
      ...payment,
      version: data.version,
      currency: data.currency,
      from_user_name: payment.from_user_id,
      to_user_name: payment.to_user_id,
      amount: Number(payment.amount),
    }));
    return { balances, debts };
  }

  async recordSettlement(groupId: string, payerId: string, payeeId: string, amount: number, _currency: string, version: number, key: string) {
    const res = await this.request(`${API_BASE}/groups/${groupId}/settle`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from_user_id: payerId,
        to_user_id: payeeId,
        amount,
        notes: 'Settlement payment',
        expected_version: version,
        idempotency_key: key,
      }),
    });
    if (!res.ok) throw await apiError(res, 'Failed to record settlement.');
    return await res.json();
  }

  async getNotifications(groupId: string): Promise<Array<{ id: string; title: string; body: string }>> {
    const res = await this.request(`${API_BASE}/groups/${groupId}/notifications`);
    if (!res.ok) throw new Error('Could not load notifications');
    return res.json();
  }

  async getSettlementHistory(groupId: string): Promise<Array<{
    id: string; from_user_id: string; to_user_id: string; amount: string;
    reversal_of: string | null; recorded_by_id?: string | null;
  }>> {
    const res = await this.request(`${API_BASE}/groups/${groupId}/settlements`);
    if (!res.ok) throw new Error('Could not load payment history');
    return res.json();
  }

  async reverseSettlement(groupId: string, id: string, version: number, key: string) {
    const res = await this.request(`${API_BASE}/groups/${groupId}/settlements/${id}/reverse`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expected_version: version, idempotency_key: key }),
    });
    if (!res.ok) throw await apiError(res, 'Could not reverse payment.');
    return res.json();
  }

  async getBalanceVersion(groupId: string): Promise<number> {
    const res = await this.request(`${API_BASE}/groups/${groupId}/balances/simplified`);
    if (!res.ok) throw new Error('Could not load current balances');
    return (await res.json()).version;
  }

  async addMember(groupId: string, name: string, email: string): Promise<Group | null> {
    const res = await this.request(`${API_BASE}/groups/${groupId}/members`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ user_id: email, name }),
    });
    if (!res.ok) throw await apiError(res, 'Failed to add member.');
    return mapGroup(await res.json());
  }

  async removeMember(groupId: string, userId: string): Promise<boolean> {
    const res = await this.request(`${API_BASE}/groups/${groupId}/members/${userId}`, {
      method: 'DELETE',
    });
    if (!res.ok) throw await apiError(res, 'Could not remove this member.');
    return true;
  }

  async sendInvitation(groupId: string, email: string): Promise<Invitation> {
    const normalizedEmail = email.trim().toLowerCase();
    const res = await this.request(`${API_BASE}/groups/${groupId}/invitations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: normalizedEmail }),
    });

    if (!res.ok) throw await apiError(res, 'Failed to send invitation.');

    return await res.json();
  }

  async getPendingInvitations(groupId: string): Promise<Invitation[]> {
    const res = await this.request(`${API_BASE}/groups/${groupId}/invitations`);
    if (!res.ok) throw new Error('Could not load pending invitations.');
    return await res.json();
  }

  async getInvitationInfo(token: string): Promise<InvitationInfo> {
    const res = await fetch(`${API_BASE}/invitations/info/${token}`);
    if (!res.ok) throw await apiError(res, 'Invitation not found or expired.');
    return await res.json();
  }

  async acceptInvitation(token: string): Promise<{ group_id: string }> {
    const response = await this.request(`${API_BASE}/invitations/accept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    if (!response.ok) throw await apiError(response, 'Could not accept the invitation.');
    return response.json();
  }

  async cancelInvitation(invitationId: string): Promise<boolean> {
    const res = await this.request(`${API_BASE}/invitations/${invitationId}`, {
      method: 'DELETE',
    });
    if (!res.ok) throw await apiError(res, 'Could not cancel this invitation.');
    return true;
  }
}

export const api = new ApiClient();
