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

const PENDING_INVITATION = 'fairsplit_pending_invitation';

export const App: React.FC = () => {
  const [recovery, setRecovery] = useState<{ token: string | null } | null>(() => {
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
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [balances, setBalances] = useState<Record<string, number>>({});
  const [simplifiedDebts, setSimplifiedDebts] = useState<SettlementTransaction[]>([]);
  const [activeTab, setActiveTab] = useState<'overview' | 'balances' | 'expenses'>('overview');

  // Modals state
  const [isExpenseModalOpen, setIsExpenseModalOpen] = useState(false);
  const [isGroupModalOpen, setIsGroupModalOpen] = useState(false);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [isAddMemberModalOpen, setIsAddMemberModalOpen] = useState(false);
  const [addMemberGroupId, setAddMemberGroupId] = useState<string>('');
  const [selectedExpense, setSelectedExpense] = useState<Expense | null>(null);
  const [inviteToken, setInviteToken] = useState(() => {
    const url = new URL(window.location.href);
    return url.searchParams.get('token') || sessionStorage.getItem(PENDING_INVITATION);
  });
  const [inviteEmail, setInviteEmail] = useState<string>();
  const [backendStatus, setBackendStatus] = useState<'checking' | 'online' | 'offline'>('checking');
  const [connectionAttempt, setConnectionAttempt] = useState(0);
  const [groupLoadError, setGroupLoadError] = useState(false);

  const closeInvitation = () => {
    setInviteToken(null);
    setInviteEmail(undefined);
    sessionStorage.removeItem(PENDING_INVITATION);
    const url = new URL(window.location.href);
    if (url.pathname === '/invite/accept') url.pathname = '/';
    url.searchParams.delete('token');
    window.history.replaceState(window.history.state, '', url);
  };

  useEffect(() => {
    if (!recovery?.token) return;
    const url = new URL(window.location.href);
    url.searchParams.delete('reset_token');
    window.history.replaceState({}, '', url.pathname + url.search + url.hash);
  }, [recovery]);

  const [supabaseSession, setSupabaseSession] = useState<Session | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    api.checkLiveBackend(controller.signal).then((online) => {
      if (!controller.signal.aborted) setBackendStatus(online ? 'online' : 'offline');
    });
    return () => controller.abort();
  }, [connectionAttempt]);

  useEffect(() => {
    if (!currentUser || !api.hasToken()) return;
    const controller = new AbortController();
    api.getGroups(controller.signal).then(
      (fetched) => {
        if (controller.signal.aborted) return;
        setGroupLoadError(false);
        setGroups(fetched);
        setSelectedGroupId((selected) =>
          fetched.some((group) => group.id === selected) ? selected : (fetched[0]?.id ?? ''),
        );
      },
      () => {
        if (!controller.signal.aborted) setGroupLoadError(true);
      },
    );
    return () => controller.abort();
  }, [currentUser, connectionAttempt]);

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
    const expired = () => { setCurrentUser(null); setGroups([]); setExpenses([]); setSelectedGroupId(''); setAuthError('Your session expired. Please sign in again.'); setIsAuthModalOpen(true); };
    window.addEventListener('fairsplit:session-expired', expired);
    return () => { cancelled = true; controller?.abort(); unsubscribe(); window.removeEventListener('fairsplit:session-expired', expired); };
  }, []);

  // When selected group changes, load its data
  useEffect(() => {
    if (!selectedGroupId) return;

    let cancelled = false;
    const loadGroupData = async () => {
      const [expList, bal, debts] = await Promise.all([
        api.getExpenses(selectedGroupId),
        api.getBalances(selectedGroupId),
        api.getSimplifiedDebts(selectedGroupId),
      ]);
      if (cancelled) return;
      setExpenses(expList);
      setBalances(bal);
      setSimplifiedDebts(debts);
    };

    void loadGroupData();
    return () => { cancelled = true; };
  }, [selectedGroupId]);

  const currentGroup = groups.find((g) => g.id === selectedGroupId) || groups[0] || null;
  const userNetBalance = currentUser ? balances[currentUser.id] || 0 : 0;
  const totalExpensesAmount = expenses.reduce((sum, e) => sum + e.amount, 0);

  // Refresh handler
  const refreshBalances = async () => {
    if (!selectedGroupId) return;
    const b = await api.getBalances(selectedGroupId);
    setBalances(b);
    const d = await api.getSimplifiedDebts(selectedGroupId);
    setSimplifiedDebts(d);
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
    const newExp = await api.createExpense({
      group_id: selectedGroupId,
      ...data,
    });
    setExpenses([newExp, ...expenses]);
    await refreshBalances();
  };

  // Create Group Handler
  const handleCreateGroup = async (name: string, currency: string) => {
    if (!currentUser || !api.hasToken()) {
      setIsAuthModalOpen(true);
      throw new Error('Sign in to create a group.');
    }
    const newGrp = await api.createGroup(name, currency, currentUser.id);
    setGroups([newGrp, ...groups]);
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
    const updatedExpenses = await api.getExpenses(selectedGroupId);
    setExpenses(updatedExpenses);
    await refreshBalances();
  };

  // Delete Expense Handler
  const handleDeleteExpense = async (expenseId: string) => {
    if (!currentUser || !api.hasToken()) {
      setIsAuthModalOpen(true);
      return;
    }
    if (!selectedGroupId) return;
    await api.deleteExpense(expenseId, selectedGroupId);
    setExpenses(expenses.filter((e) => e.id !== expenseId));
    await refreshBalances();
  };

  // Update Expense Handler
  const handleUpdateExpense = async (expenseId: string, updates: Parameters<typeof api.updateExpense>[2]) => {
    if (!currentUser || !api.hasToken()) {
      setIsAuthModalOpen(true);
      return;
    }
    if (!selectedGroupId) return;
    const updated = await api.updateExpense(expenseId, selectedGroupId, updates);
    setExpenses(expenses.map((e) => (e.id === expenseId ? updated : e)));
    setSelectedExpense(updated);
    await refreshBalances();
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
      setGroups(groups.map((g) => (g.id === updated.id ? updated : g)));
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
        groups.map((g) => {
          if (g.id !== groupId) return g;
          return { ...g, members: g.members.filter((m) => m.user_id !== userId) };
        })
      );
      // Refresh balances since member composition changed
      if (groupId === selectedGroupId) {
        await refreshBalances();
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

      {(backendStatus === 'offline' || (currentUser && groupLoadError)) && (
        <div className="app-container" role="alert" style={{ paddingTop: 16 }}>
          <p style={{ color: 'var(--color-error)' }}>
            {backendStatus === 'offline'
              ? 'FairSplit is having trouble connecting. Try again in a moment.'
              : 'Your groups could not be loaded. Try again in a moment.'}
          </p>
          <button type="button" className="btn btn-secondary" style={{ marginTop: 8 }} onClick={() => {
            setBackendStatus('checking');
            setGroupLoadError(false);
            setConnectionAttempt((previous) => previous + 1);
          }}>Retry connection</button>
        </div>
      )}

      {/* Hero Band with warm cream & metric cards */}
      <HeroBand
        currentGroup={currentGroup}
        currentUser={currentUser}
        userNetBalance={userNetBalance}
        totalExpensesAmount={totalExpensesAmount}
        expensesCount={expenses.length}
        onOpenExpenseModal={handleOpenNewExpense}
        onOpenGroupModal={handleOpenNewGroup}
      />

      {/* Main Content Area */}
      <main className="app-container" style={{ flex: 1, paddingTop: '36px' }}>
        {/* Ledgers / Group Cards Row */}
        <GroupSelector
          groups={groups}
          selectedGroupId={selectedGroupId}
          currentUserId={currentUser?.id}
          onSelectGroup={(id) => setSelectedGroupId(id)}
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
        {currentGroup ? (
          <>
            {activeTab === 'overview' && (
              <>
                <BalanceView key={currentGroup.id}
                  group={currentGroup}
                  balances={balances}
                  simplifiedDebts={simplifiedDebts}
                  onSettle={handleSettle}
                  onRefresh={refreshBalances}
                />
                <ExpensesList
                  expenses={expenses}
                  currency={currentGroup.currency}
                  onOpenNewExpense={handleOpenNewExpense}
                  onSelectExpense={setSelectedExpense}
                />
              </>
            )}

            {activeTab === 'balances' && (
              <BalanceView key={currentGroup.id}
                group={currentGroup}
                balances={balances}
                simplifiedDebts={simplifiedDebts}
                onSettle={handleSettle}
                onRefresh={refreshBalances}
              />
            )}

            {activeTab === 'expenses' && (
              <ExpensesList
                expenses={expenses}
                currency={currentGroup.currency}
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
          key={inviteToken}
          token={inviteToken}
          currentUser={api.hasToken() ? currentUser : null}
          isSigningIn={isSigningIn}
          onOpenAuth={(email) => {
            sessionStorage.setItem(PENDING_INVITATION, inviteToken);
            setInviteEmail(email);
            setIsAuthModalOpen(true);
          }}
          onClose={closeInvitation}
          onAccepted={async (groupId) => {
            const refreshed = await api.getGroups();
            setGroups(refreshed);
            setSelectedGroupId(groupId);
            setGroupLoadError(false);
            closeInvitation();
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
      {recovery && <PasswordRecovery token={recovery.token} onClose={() => { setRecovery(null); setIsAuthModalOpen(true); }} />}
      <AuthModal
        key={inviteEmail ?? 'account'}
        invitedEmail={inviteEmail}
        externalError={authError}
        onForgotPassword={() => { setIsAuthModalOpen(false); setRecovery({ token: null }); }}
        isOpen={isAuthModalOpen}
        currentUser={currentUser}
        supabaseSession={supabaseSession}
        onClose={() => setIsAuthModalOpen(false)}
        onSelectUser={(u) => {
          setCurrentUser(u);
          if (u) setAuthError('');
          if (u) {
            localStorage.setItem('sw_current_user', JSON.stringify(u));
          } else {
            localStorage.removeItem('sw_current_user');
            setGroups([]);
            setSelectedGroupId('');
            setExpenses([]);
            setBalances({});
            setSimplifiedDebts([]);
          }
        }}
        onSupabaseLogout={async () => {
          await signOutSupabase();
          setSupabaseSession(null);
          api.clearToken();
          localStorage.removeItem('sw_current_user');
          setCurrentUser(null);
          setGroups([]);
          setIsAuthModalOpen(false);
        }}
      />
    </div>
  );
};

export default App;
