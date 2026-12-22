import React, { useState, useEffect } from 'react';
import { useDarkMode } from './utils/useDarkMode';

import {
  api,
  type Group,
  type Expense,
  type User,
  type SettlementTransaction,
  type SplitStrategy,
  type SplitItem,
} from './api/client';
import { onAuthStateChange, signOutSupabase, type Session } from './utils/supabase';
import { TopNav } from './components/TopNav';
import { HeroBand } from './components/HeroBand';
import { GroupSelector } from './components/GroupSelector';
import { BalanceView } from './components/BalanceView';
import { ExpensesList } from './components/ExpensesList';
import { ExpenseModal } from './components/ExpenseModal';
import { ExpenseDetailModal } from './components/ExpenseDetailModal';
import { NewGroupModal } from './components/NewGroupModal';
import { AddMemberModal } from './components/AddMemberModal';
import { AcceptInvitationModal } from './components/AcceptInvitationModal';
import { AuthModal } from './components/AuthModal';
import { PasswordRecovery } from './components/PasswordRecovery';
import { Footer } from './components/Footer';

type GroupLoad =
  | { groupId: string; status: 'loading' }
  | { groupId: string; status: 'error'; message: string }
  | {
      groupId: string; status: 'ready'; expenses: Expense[];
      balances: Record<string, number>; debts: SettlementTransaction[];
    };

const PENDING_INVITATION = 'fairsplit:pending-invitation';

export const App: React.FC = () => {
  const [recovery, setRecovery] = useState<{ token: string | null; email?: string } | null>(() => {
    const url = new URL(window.location.href);
    const token = url.searchParams.get('reset_token');
    if (!token) return null;
    return { token };
  });
  const [authError, setAuthError] = useState('');
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [isDark, toggleDark] = useDarkMode();

  const [currentUser, setCurrentUser] = useState<User | null>(() => {
    try {
      const saved = localStorage.getItem('sw_current_user');
      if (saved) return JSON.parse(saved);
    } catch {
      // ignore
    }
    return null;
  });
  const [groups, setGroups] = useState<Group[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<string>('');
  const [groupLoad, setGroupLoad] = useState<GroupLoad | null>(null);
  const [groupRevision, setGroupRevision] = useState(0);
  const [groupsError, setGroupsError] = useState('');
  const [groupsRevision, setGroupsRevision] = useState(0);
  const [activeTab, setActiveTab] = useState<'overview' | 'balances' | 'expenses'>('overview');

  // Modals state
  const [isExpenseModalOpen, setIsExpenseModalOpen] = useState(false);
  const [isGroupModalOpen, setIsGroupModalOpen] = useState(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [isAddMemberModalOpen, setIsAddMemberModalOpen] = useState(false);
  const [addMemberGroupId, setAddMemberGroupId] = useState<string>('');
  const [selectedExpense, setSelectedExpense] = useState<Expense | null>(null);
  const [inviteToken, setInviteToken] = useState<string | null>(() =>
    new URLSearchParams(window.location.search).get('token') ?? sessionStorage.getItem(PENDING_INVITATION)
  );

  const closeInvitation = () => {
    sessionStorage.removeItem(PENDING_INVITATION);
    setInviteToken(null);
  };

  useEffect(() => {
    if (!recovery?.token) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('reset_token');
    window.history.replaceState({}, '', url.pathname + url.search + url.hash);
  }, [recovery]);

  useEffect(() => {
    if (!inviteToken) return;
    sessionStorage.setItem(PENDING_INVITATION, inviteToken);
    const url = new URL(window.location.href);
    url.searchParams.delete('token');
    window.history.replaceState({}, '', url.pathname + url.search + url.hash);
  }, [inviteToken]);

  // Supabase session state — tracks Google OAuth + any Supabase auth
  const [supabaseSession, setSupabaseSession] = useState<Session | null>(null);

  const currentUserId = currentUser?.id;
  useEffect(() => {
    if (!currentUserId || !api.hasToken()) return;
    let active = true;
    api.getGroups().then((list) => {
      if (!active) return;
      setGroups(list);
      setGroupsError('');
      setSelectedGroupId((previous) => list.some((group) => group.id === previous)
        ? previous : list[0]?.id ?? '');
    }).catch(() => { if (active) setGroupsError('Could not load your groups.'); });
    return () => { active = false; };
  }, [currentUserId, groupsRevision]);

  // Exchange only a verified Supabase access token for the app session.
  useEffect(() => {
    let cancelled = false;
    let sequence = 0;
    let controller: AbortController | null = null;
    const sync = async (session: Session | null) => {
      const request = ++sequence;
      controller?.abort();
      if (!session) return;
      controller = new AbortController();
      const signal = controller.signal;
      setSupabaseSession(session);
      setIsSigningIn(true);
      setAuthError('');
      try {
        const user = await api.syncOAuthUser(session.access_token, signal);
        if (cancelled || request !== sequence || signal.aborted) return;
        setCurrentUser(user);
        localStorage.setItem('sw_current_user', JSON.stringify(user));
      } catch (err) {
        if (cancelled || request !== sequence || signal.aborted) return;
        api.clearToken();
        setCurrentUser(null);
        localStorage.removeItem('sw_current_user');
        setAuthError(err instanceof Error ? err.message : 'Google sign-in could not be verified. Please try again.');
        setIsAuthModalOpen(true);
      } finally {
        if (!cancelled && request === sequence) setIsSigningIn(false);
      }
    };
    const unsubscribe = onAuthStateChange((session) => { void sync(session); });
    const expired = () => { setCurrentUser(null); setGroups([]); setGroupLoad(null); setSelectedGroupId(''); setAuthError('Your session expired. Please sign in again.'); setIsAuthModalOpen(true); };
    window.addEventListener('fairsplit:session-expired', expired);
    return () => { cancelled = true; controller?.abort(); unsubscribe(); window.removeEventListener('fairsplit:session-expired', expired); };
  }, []);

  useEffect(() => {
    if (!selectedGroupId) return;
    let active = true;
    const groupId = selectedGroupId;
    setGroupLoad({ groupId, status: 'loading' });
    Promise.all([api.getExpenses(groupId), api.getSettlementPlan(groupId)])
      .then(([expenses, plan]) => {
        if (active) setGroupLoad({ groupId, status: 'ready', expenses, ...plan });
      })
      .catch(() => {
        if (active) setGroupLoad({ groupId, status: 'error', message: 'Could not load this group.' });
      });
    return () => { active = false; };
  }, [selectedGroupId, groupRevision]);

  const currentGroup = groups.find((group) => group.id === selectedGroupId) ?? null;
  const selectedLoad = groupLoad?.groupId === selectedGroupId ? groupLoad : null;
  const snapshot = selectedLoad?.status === 'ready' ? selectedLoad : null;
  const expenses = snapshot?.expenses ?? [];
  const userNetBalance = currentUser ? snapshot?.balances[currentUser.id] ?? 0 : 0;
  const totalExpensesAmount = expenses.reduce((sum, expense) => sum + expense.amount, 0);

  const refreshGroup = () => {
    if (selectedGroupId) {
      setGroupLoad({ groupId: selectedGroupId, status: 'loading' });
      setGroupRevision((revision) => revision + 1);
    }
  };

  // Safe trigger handlers that gate on authentication
  const handleOpenNewGroup = () => {
    if (!currentUser || !api.hasToken()) {
      setIsAuthModalOpen(true);
    } else {
      setIsGroupModalOpen(true);
    }
  };

  const handleOpenNewExpense = () => {
    if (!currentUser || !api.hasToken()) {
      setIsAuthModalOpen(true);
    } else {
      setIsExpenseModalOpen(true);
    }
  };

  // Add Expense Handler
  const handleAddExpense = async (data: {
    description: string;
    amount: number;
    currency: string;
    paid_by_id: string;
    split_strategy: SplitStrategy;
    splits: SplitItem[];
  }) => {
    if (!currentUser || !api.hasToken()) {
      setIsAuthModalOpen(true);
      throw new Error('Please sign in to record an expense.');
    }
    if (!selectedGroupId) {
      throw new Error('Please select or create a group first.');
    }
    await api.createExpense({
      group_id: selectedGroupId,
      ...data,
    });
    refreshGroup();
  };

  // Create Group Handler
  const handleCreateGroup = async (name: string, currency: string) => {
    if (!currentUser || !api.hasToken()) {
      setIsAuthModalOpen(true);
      throw new Error('Sign in to create a group.');
    }
    const newGrp = await api.createGroup(name, currency);
    setGroups((previous) => [newGrp, ...previous]);
    setSelectedGroupId(newGrp.id);
  };

  // Record Settlement Handler
  const handleSettle = async (payerId: string, payeeId: string, amount: number, version: number, key: string) => {
    if (!currentUser || !api.hasToken()) {
      setIsAuthModalOpen(true);
      return;
    }
    if (!selectedGroupId || !currentGroup) return;
    await api.recordSettlement(selectedGroupId, payerId, payeeId, amount, currentGroup.currency, version, key);
    refreshGroup();
  };

  // Delete Expense Handler
  const handleDeleteExpense = async (expenseId: string) => {
    if (!currentUser || !api.hasToken()) {
      setIsAuthModalOpen(true);
      return;
    }
    if (!selectedGroupId) return;
    await api.deleteExpense(expenseId, selectedGroupId);
    refreshGroup();
  };

  // Update Expense Handler
  const handleUpdateExpense = async (expenseId: string, updates: Parameters<typeof api.updateExpense>[2]) => {
    if (!currentUser || !api.hasToken()) {
      setIsAuthModalOpen(true);
      return;
    }
    if (!selectedGroupId) return;
    const updated = await api.updateExpense(expenseId, selectedGroupId, updates);
    setSelectedExpense(updated);
    refreshGroup();
  };

  // Add Member Handler
  const handleOpenAddMember = (groupId: string) => {
    if (!currentUser || !api.hasToken()) {
      setIsAuthModalOpen(true);
      return;
    }
    setAddMemberGroupId(groupId);
    setIsAddMemberModalOpen(true);
  };

  const handleAddMember = async (name: string, email: string) => {
    if (!addMemberGroupId) return;
    const updated = await api.addMember(addMemberGroupId, name, email);
    if (updated) {
      setGroups((previous) => previous.map((g) => (g.id === updated.id ? updated : g)));
    }
  };

  // Remove Member Handler
  const handleRemoveMember = async (groupId: string, userId: string, userName: string) => {
    if (!currentUser || !api.hasToken()) {
      setIsAuthModalOpen(true);
      return;
    }
    const confirmed = window.confirm(`Remove ${userName} from this group?`);
    if (!confirmed) return;
    const success = await api.removeMember(groupId, userId);
    if (success) {
      setGroups(
        (previous) => previous.map((g) => {
          if (g.id !== groupId) return g;
          return { ...g, members: g.members.filter((m) => m.user_id !== userId) };
        })
      );
      // Refresh balances since member composition changed
      if (groupId === selectedGroupId) {
        refreshGroup();
      }
    }
  };

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      {/* Navigation */}
      <TopNav
        isSigningIn={isSigningIn}
        currentUser={currentUser}
        isDark={isDark}
        onToggleDark={toggleDark}
        onOpenAuth={() => setIsAuthModalOpen(true)}
        onOpenNewGroup={handleOpenNewGroup}
        onOpenNewExpense={handleOpenNewExpense}
      />

      {/* Hero Band with warm cream & metric cards */}
      <HeroBand
        currentGroup={currentGroup}
        currentUser={currentUser}
        userNetBalance={userNetBalance}
        totalExpensesAmount={totalExpensesAmount}
        expensesCount={expenses.length}
        summaryAvailable={!!snapshot}
        onOpenExpenseModal={handleOpenNewExpense}
        onOpenGroupModal={handleOpenNewGroup}
      />

      {/* Main Content Area */}
      <main className="app-container" style={{ flex: 1, paddingTop: '36px' }}>
        {/* Ledgers / Group Cards Row */}
        <GroupSelector
          groups={groups}
          selectedGroupId={selectedGroupId}
          currentUserId={currentUserId}
          onSelectGroup={(id) => {
            setSelectedExpense(null);
            setSelectedGroupId(id);
          }}
          onOpenNewGroup={handleOpenNewGroup}
          onAddMember={handleOpenAddMember}
          onRemoveMember={handleRemoveMember}
        />

        {/* Section Navigation — Apple Segmented Control */}
        <div className="segmented-control" style={{ marginBottom: '28px' }}>
          <button
            className={`segmented-btn ${activeTab === 'overview' ? 'active' : ''}`}
            onClick={() => setActiveTab('overview')}
          >
            Overview
          </button>
          <button
            className={`segmented-btn ${activeTab === 'balances' ? 'active' : ''}`}
            onClick={() => setActiveTab('balances')}
          >
            Settlement Plan
          </button>
          <button
            className={`segmented-btn ${activeTab === 'expenses' ? 'active' : ''}`}
            onClick={() => setActiveTab('expenses')}
          >
            Expenses ({expenses.length})
          </button>
        </div>

        {/* Tab Content */}
        {groupsError && <div role="alert">
          {groupsError} <button className="btn btn-secondary"
            onClick={() => setGroupsRevision((revision) => revision + 1)}>Retry groups</button>
        </div>}
        {currentGroup && !snapshot ? (
          selectedLoad?.status === 'error' ? (
            <div role="alert" className="card-cream" style={{ padding: 24 }}>
              <p>{selectedLoad.message} Balances and expenses are temporarily unavailable.</p>
              <button className="btn btn-secondary" onClick={refreshGroup}>Retry</button>
            </div>
          ) : <p role="status">Loading expenses and balances…</p>
        ) : currentGroup && snapshot ? (
          <>
            {activeTab === 'overview' && (
              <>
                <BalanceView key={currentGroup.id}
                  group={currentGroup}
                  currentUserId={currentUserId}
                  balances={snapshot.balances}
                  simplifiedDebts={snapshot.debts}
                  onSettle={handleSettle}
                  onRefresh={refreshGroup}
                />
                <ExpensesList
                  expenses={expenses}
                  currency={currentGroup.currency}
                  members={currentGroup.members}
                  onOpenNewExpense={handleOpenNewExpense}
                  onSelectExpense={setSelectedExpense}
                />
              </>
            )}

            {activeTab === 'balances' && (
              <BalanceView key={currentGroup.id}
                group={currentGroup}
                currentUserId={currentUserId}
                balances={snapshot.balances}
                simplifiedDebts={snapshot.debts}
                onSettle={handleSettle}
                onRefresh={refreshGroup}
              />
            )}

            {activeTab === 'expenses' && (
              <ExpensesList
                expenses={expenses}
                currency={currentGroup.currency}
                members={currentGroup.members}
                onOpenNewExpense={handleOpenNewExpense}
                onSelectExpense={setSelectedExpense}
              />
            )}
          </>
        ) : (
          <div
            style={{
              textAlign: 'center',
              padding: '64px 20px',
              backgroundColor: 'var(--color-card)',
              borderRadius: 'var(--radius-lg)',
              border: '1px dashed var(--color-hairline)',
              marginTop: '16px',
            }}
          >
            <h3 style={{ fontSize: '18px', fontWeight: 600, color: 'var(--color-primary)', marginBottom: '8px' }}>
              No group selected
            </h3>
            <p style={{ fontSize: '14px', color: 'var(--color-secondary)', maxWidth: '440px', margin: '0 auto 20px' }}>
              Sign in and create a group to start sharing expenses.
            </p>
            <button
              className="btn btn-primary"
              onClick={handleOpenNewGroup}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}
            >
              + Create Group
            </button>
          </div>
        )}
      </main>

      {/* Footer & Pre-footer Callout */}
      <Footer />

      {/* Modals */}
      {currentGroup && (
        <ExpenseModal
          group={currentGroup}
          isOpen={isExpenseModalOpen}
          onClose={() => setIsExpenseModalOpen(false)}
          onSubmit={handleAddExpense}
        />
      )}

      <NewGroupModal
        isOpen={isGroupModalOpen}
        currentUser={currentUser}
        onOpenAuth={() => setIsAuthModalOpen(true)}
        onClose={() => setIsGroupModalOpen(false)}
        onSubmit={handleCreateGroup}
      />

      {currentGroup && (
        <AddMemberModal
          isOpen={isAddMemberModalOpen}
          groupId={addMemberGroupId || currentGroup.id}
          groupName={groups.find((g) => g.id === addMemberGroupId)?.name || currentGroup.name}
          onClose={() => setIsAddMemberModalOpen(false)}
          onSubmit={handleAddMember}
        />
      )}

      {inviteToken && !isAuthModalOpen && !recovery && (
        <AcceptInvitationModal
          token={inviteToken}
          currentUser={currentUser}
          onClose={closeInvitation}
          onSignIn={() => setIsAuthModalOpen(true)}
          onVerifyEmail={() => setRecovery({ token: null, email: currentUser?.email })}
          onAccepted={(groupId) => {
            closeInvitation();
            setSelectedGroupId(groupId);
            setGroupsRevision((revision) => revision + 1);
          }}
        />
      )}

      {currentGroup && selectedExpense && (
        <ExpenseDetailModal
          expense={selectedExpense}
          group={currentGroup}
          isOpen={!!selectedExpense}
          onClose={() => setSelectedExpense(null)}
          onDelete={handleDeleteExpense}
          onUpdate={handleUpdateExpense}
        />
      )}

      {authError && <div role="alert" style={{ padding: 16, color: 'var(--color-error)' }}>{authError}<button onClick={() => setAuthError('')}>Dismiss</button></div>}
      {recovery && <PasswordRecovery token={recovery.token} initialEmail={recovery.email}
        onPasswordUpdated={() => {
          api.clearToken();
          localStorage.removeItem('sw_current_user');
          setCurrentUser(null);
          setGroups([]);
          setSelectedGroupId('');
        }}
        onClose={() => { setRecovery(null); setIsAuthModalOpen(!currentUser); }} />}
      <AuthModal
        externalError={authError}
        onForgotPassword={() => { setIsAuthModalOpen(false); setRecovery({ token: null, email: currentUser?.email }); }}
        isOpen={isAuthModalOpen}
        currentUser={currentUser}
        supabaseSession={supabaseSession}
        onClose={() => setIsAuthModalOpen(false)}
        onSelectUser={(u) => {
          setCurrentUser(u);
          if (u) setAuthError('');
          if (!u) {
            localStorage.removeItem('sw_current_user');
            setGroups([]);
            setSelectedGroupId('');
            setGroupsError('');
          }
        }}
        onSupabaseLogout={async () => {
          await signOutSupabase();
          setSupabaseSession(null);
          api.clearToken();
          localStorage.removeItem('sw_current_user');
          setCurrentUser(null);
          setGroups([]);
          setSelectedGroupId('');
          setGroupsError('');
          setIsAuthModalOpen(false);
        }}
      />
    </div>
  );
};

export default App;
