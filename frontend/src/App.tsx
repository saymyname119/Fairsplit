import React, { useState, useEffect, useCallback } from 'react';
import { useDarkMode } from './utils/useDarkMode';

import {
  api as liveApi,
  type Group,
  type Expense,
  type ExpenseHistory,
  type User,
  type SettlementTransaction,
  type SplitStrategy,
  type SplitItem,
} from './api/client';
import { demoUser, demoWorkspace, type Workspace } from './api/demo';
import { discardGoogleSession, getGoogleAccessToken, isGoogleCallback } from './utils/supabase';
import { nextDialog, rememberAction, resumeAction, type WorkspaceAction } from './utils/workspaceAction';
import { TopNav } from './components/TopNav';
import { HeroBand } from './components/HeroBand';
import { GroupSelector } from './components/GroupSelector';
import { BalanceView } from './components/BalanceView';
import { ExpensesList, HISTORY_PAGE_SIZE } from './components/ExpensesList';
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
      groupId: string; status: 'ready'; history: ExpenseHistory;
      balances: Record<string, number>; debts: SettlementTransaction[];
    };

const PENDING_INVITATION = 'fairsplit:pending-invitation';
const isDemo = window.location.pathname.replace(/\/$/, '') === '/demo';
const initialAction = isDemo ? null : resumeAction(isGoogleCallback);
let restoringSession: Promise<User | null> | null = null;

function restoreAccount() {
  if (!restoringSession) {
    restoringSession = (async () => {
      for (const key of ['sw_token', 'sw_refresh_token', 'sw_current_user']) {
        localStorage.removeItem(key);
      }
      const googleToken = await getGoogleAccessToken();
      if (!googleToken) return liveApi.restoreSession();
      try {
        return await liveApi.syncOAuthUser(googleToken);
      } finally {
        discardGoogleSession();
      }
    })().finally(() => { restoringSession = null; });
  }
  return restoringSession;
}

export const App: React.FC = () => {
  const api: Workspace = isDemo ? demoWorkspace : liveApi;
  const [recovery, setRecovery] = useState<{ token: string | null; email?: string } | null>(() => {
    if (isDemo) return null;
    const url = new URL(window.location.href);
    const token = url.searchParams.get('reset_token');
    if (!token) return null;
    return { token };
  });
  const [authError, setAuthError] = useState('');
  const [isSigningIn, setIsSigningIn] = useState(!isDemo);
  const [isDark, toggleDark] = useDarkMode();

  const [currentUser, setCurrentUser] = useState<User | null>(isDemo ? demoUser : null);
  const [groups, setGroups] = useState<Group[] | null>(null);
  const [memberError, setMemberError] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState<string>('');
  const [groupLoad, setGroupLoad] = useState<GroupLoad | null>(null);
  const [groupRevision, setGroupRevision] = useState(0);
  const [groupsError, setGroupsError] = useState('');
  const [groupsRevision, setGroupsRevision] = useState(0);
  const [activeTab, setActiveTab] = useState<'overview' | 'balances' | 'expenses'>('overview');

  // Modals state
  const [action, setAction] = useState<WorkspaceAction | null>(initialAction);
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);
  const [isAddMemberModalOpen, setIsAddMemberModalOpen] = useState(false);
  const [selectedExpense, setSelectedExpense] = useState<Expense | null>(null);
  const [inviteToken, setInviteToken] = useState<string | null>(() =>
    isDemo ? null : new URLSearchParams(window.location.search).get('token') ?? sessionStorage.getItem(PENDING_INVITATION)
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

  const clearAccount = useCallback(() => {
    setCurrentUser(null);
    setGroups(null);
    setGroupLoad(null);
    setSelectedGroupId('');
    setGroupsError('');
    setSelectedExpense(null);
    setAction(null);
    rememberAction(null);
    setMemberError('');
    setIsAddMemberModalOpen(false);
  }, []);

  const currentUserId = currentUser?.id;
  useEffect(() => {
    if (!currentUserId) return;
    let active = true;
    api.getGroups().then((list) => {
      if (!active) return;
      setGroups(list);
      setGroupsError('');
      setSelectedGroupId((previous) => list.some((group) => group.id === previous)
        ? previous : list[0]?.id ?? '');
    }).catch(() => { if (active) setGroupsError('Could not load your groups.'); });
    return () => { active = false; };
  }, [api, currentUserId, groupsRevision]);

  useEffect(() => {
    if (isDemo) return;
    let cancelled = false;
    restoreAccount().then((user) => {
      if (!cancelled) setCurrentUser(user);
    }).catch((error: unknown) => {
      if (!cancelled) setAuthError(error instanceof Error ? error.message : 'Could not load your session.');
    }).finally(() => {
      if (!cancelled) setIsSigningIn(false);
    });
    const expired = () => {
      clearAccount();
      setAuthError('Your session expired. Please sign in again.');
      setIsAuthModalOpen(true);
    };
    window.addEventListener('fairsplit:session-expired', expired);
    return () => { cancelled = true; window.removeEventListener('fairsplit:session-expired', expired); };
  }, [clearAccount]);

  useEffect(() => {
    if (!selectedGroupId) return;
    let active = true;
    const groupId = selectedGroupId;
    Promise.all([api.getExpenseHistory(groupId, { limit: HISTORY_PAGE_SIZE }), api.getSettlementPlan(groupId)])
      .then(([history, plan]) => {
        if (active) setGroupLoad({ groupId, status: 'ready', history, ...plan });
      })
      .catch(() => {
        if (active) setGroupLoad({ groupId, status: 'error', message: 'Could not load this group.' });
      });
    return () => { active = false; };
  }, [api, selectedGroupId, groupRevision]);

  const currentGroup = groups?.find((group) => group.id === selectedGroupId) ?? null;
  const dialog = inviteToken || recovery ? null : nextDialog(action, isSigningIn, !!currentUser,
    groups ? currentGroup?.members.length ?? 0 : null);
  const showAuth = !isDemo && !isSigningIn && (isAuthModalOpen || dialog === 'auth');
  const selectedLoad = groupLoad?.groupId === selectedGroupId ? groupLoad : null;
  const snapshot = selectedLoad?.status === 'ready' ? selectedLoad : null;
  const userNetBalance = currentUser ? snapshot?.balances[currentUser.id] ?? 0 : 0;

  const refreshGroup = () => {
    if (selectedGroupId) {
      setGroupLoad({ groupId: selectedGroupId, status: 'loading' });
      setGroupRevision((revision) => revision + 1);
    }
  };

  const resetDemo = () => {
    demoWorkspace.reset();
    window.location.reload();
  };

  const handleOpenNewGroup = () => setAction('group');
  const handleOpenNewExpense = () => setAction('expense');

  // Add Expense Handler
  const handleAddExpense = async (data: {
    description: string;
    amount: number;
    currency: string;
    paid_by_id: string;
    split_strategy: SplitStrategy;
    splits: SplitItem[];
  }) => {
    if (!currentUser) {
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
    if (!currentUser) {
      setIsAuthModalOpen(true);
      throw new Error('Sign in to create a group.');
    }
    const newGrp = await api.createGroup(name, currency);
    setGroups((previous) => [newGrp, ...(previous ?? [])]);
    setSelectedGroupId(newGrp.id);
    setActiveTab('overview');
    setMemberError('');
  };

  // Record Settlement Handler
  const handleSettle = async (payerId: string, payeeId: string, amount: number, version: number, key: string) => {
    if (!currentUser) {
      setIsAuthModalOpen(true);
      return;
    }
    if (!selectedGroupId || !currentGroup) return;
    await api.recordSettlement(selectedGroupId, payerId, payeeId, amount, currentGroup.currency, version, key);
    refreshGroup();
  };

  // Delete Expense Handler
  const handleDeleteExpense = async (expenseId: string) => {
    if (!currentUser) {
      setIsAuthModalOpen(true);
      return;
    }
    if (!selectedGroupId) return;
    await api.deleteExpense(expenseId, selectedGroupId);
    refreshGroup();
  };

  // Update Expense Handler
  const handleUpdateExpense = async (expenseId: string, updates: Parameters<typeof api.updateExpense>[2]) => {
    if (!currentUser) {
      setIsAuthModalOpen(true);
      return;
    }
    if (!selectedGroupId) return;
    const updated = await api.updateExpense(expenseId, selectedGroupId, updates);
    setSelectedExpense(updated);
    refreshGroup();
  };

  // Add Member Handler
  const handleOpenAddMember = () => setIsAddMemberModalOpen(true);

  const handleAddMember = async (name: string, email: string) => {
    if (!currentGroup) return;
    const updated = await api.addMember(currentGroup.id, name, email);
    if (updated) {
      setGroups((previous) => previous?.map((g) => (g.id === updated.id ? updated : g)) ?? null);
      setMemberError('');
    }
  };

  // Remove Member Handler
  const handleRemoveMember = async (groupId: string, userId: string, userName: string) => {
    if (!currentUser) {
      setIsAuthModalOpen(true);
      return;
    }
    const confirmed = window.confirm(`Remove ${userName} from this group?`);
    if (!confirmed) return;
    setMemberError('');
    try {
      if (!await api.removeMember(groupId, userId)) {
        throw new Error('Settle this member’s balance before removing them.');
      }
      setGroups(
        (previous) => previous?.map((g) => {
          if (g.id !== groupId) return g;
          return { ...g, members: g.members.filter((m) => m.user_id !== userId) };
        }) ?? null
      );
      // Refresh balances since member composition changed
      if (groupId === selectedGroupId) {
        refreshGroup();
      }
    } catch (error) {
      setMemberError(error instanceof Error ? error.message : 'Could not remove this member.');
    }
  };

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      {/* Navigation */}
      <TopNav
        isDemo={isDemo}
        isSigningIn={isSigningIn}
        currentUser={currentUser}
        isDark={isDark}
        onToggleDark={toggleDark}
        onOpenAuth={() => setIsAuthModalOpen(true)}
        onOpenNewGroup={handleOpenNewGroup}
        onOpenNewExpense={handleOpenNewExpense}
      />

      {isDemo && <div className="demo-banner">
        <div className="app-container demo-banner-inner">
          <span>Demo workspace. Sample data and changes stay in this tab.</span>
          <button type="button" className="btn-text-link" onClick={resetDemo}>Reset demo</button>
        </div>
      </div>}

      {/* Hero Band with warm cream & metric cards */}
      <HeroBand
        isLoading={isSigningIn || (!!currentUser && !groups && !groupsError)}
        currentGroup={currentGroup}
        currentUser={currentUser}
        userNetBalance={userNetBalance}
        totalExpensesAmount={snapshot?.history.totalAmount ?? 0}
        expensesCount={snapshot?.history.totalCount ?? 0}
        summaryAvailable={!!snapshot}
        onOpenExpenseModal={handleOpenNewExpense}
        onOpenGroupModal={handleOpenNewGroup}
      />

      {/* Main Content Area */}
      <main className="app-container" style={{ flex: currentUser ? 1 : undefined, width: '100%', paddingTop: currentUser || authError ? '28px' : 0 }}>
        {authError && !showAuth && <div className="inline-message" role="alert">
          {authError}
          <button className="btn btn-secondary" onClick={() => window.location.reload()}>Retry</button>
          <button className="btn-text-link" onClick={() => setAuthError('')}>Dismiss</button>
        </div>}
        {groupsError ? <div role="alert" className="inline-message">
          {groupsError} <button className="btn btn-secondary" onClick={() => {
            setGroupsError('');
            setGroupsRevision((revision) => revision + 1);
          }}>Retry groups</button>
        </div> : currentUser && !groups ? (
          <p role="status">Loading your groups…</p>
        ) : groups && (
          <GroupSelector
            groups={groups}
            selectedGroupId={selectedGroupId}
            currentUserId={currentUserId}
            onSelectGroup={(id) => {
              setMemberError('');
              setSelectedExpense(null);
              if (id !== selectedGroupId) setGroupLoad(null);
              setSelectedGroupId(id);
            }}
            onOpenNewGroup={handleOpenNewGroup}
            onAddMember={handleOpenAddMember}
            onRemoveMember={handleRemoveMember}
          />
        )}
        {memberError && <div className="inline-message" role="alert">
          {memberError} <button className="btn-text-link" onClick={() => setMemberError('')}>Dismiss</button>
        </div>}

        {currentGroup && <>
          <div className="segmented-control group-tabs">
            <button className={`segmented-btn ${activeTab === 'overview' ? 'active' : ''}`}
              aria-pressed={activeTab === 'overview'} onClick={() => setActiveTab('overview')}>Overview</button>
            <button className={`segmented-btn ${activeTab === 'balances' ? 'active' : ''}`}
              aria-pressed={activeTab === 'balances'} onClick={() => setActiveTab('balances')}>Settlement Plan</button>
            <button className={`segmented-btn ${activeTab === 'expenses' ? 'active' : ''}`}
              aria-pressed={activeTab === 'expenses'} onClick={() => setActiveTab('expenses')}>
              Expenses{snapshot && ` (${snapshot.history.totalCount})`}
            </button>
          </div>

          {snapshot ? (
            <>
              {activeTab !== 'expenses' && (
                <BalanceView key={currentGroup.id}
                  api={api}
                  group={currentGroup}
                  currentUserId={currentUserId}
                  balances={snapshot.balances}
                  simplifiedDebts={snapshot.debts}
                  onSettle={handleSettle}
                  onRefresh={refreshGroup}
                />
              )}
              {activeTab !== 'balances' && (
                <ExpensesList key={currentGroup.id}
                  api={api}
                  group={currentGroup}
                  initialPage={snapshot.history}
                  onOpenNewExpense={handleOpenNewExpense}
                  onSelectExpense={setSelectedExpense}
                />
              )}
            </>
          ) : selectedLoad?.status === 'error' ? (
            <div role="alert" className="card-cream" style={{ padding: 24 }}>
              <p>{selectedLoad.message} Balances and expenses are temporarily unavailable.</p>
              <button className="btn btn-secondary" onClick={refreshGroup}>Retry</button>
            </div>
          ) : <p role="status">Loading expenses and balances…</p>}
        </>}
      </main>

      {/* Footer & Pre-footer Callout */}
      <Footer />

      {/* Modals */}
      {currentGroup && (
        <ExpenseModal
          onPreview={(text) => api.parseExpense(currentGroup.id, text)}
          group={currentGroup}
          currentUserId={currentUserId}
          isOpen={dialog === 'expense'}
          onClose={() => setAction(null)}
          onSubmit={handleAddExpense}
        />
      )}

      {dialog === 'group' && <NewGroupModal
        onClose={() => setAction(null)}
        onSubmit={handleCreateGroup}
      />}

      {currentGroup && (isAddMemberModalOpen || dialog === 'members') && (
        <AddMemberModal
          key={currentGroup.id}
          isDemo={isDemo}
          isOpen
          forExpense={dialog === 'members'}
          groupId={currentGroup.id}
          groupName={currentGroup.name}
          onClose={() => { setIsAddMemberModalOpen(false); setAction(null); }}
          onSubmit={handleAddMember}
        />
      )}

      {inviteToken && !isSigningIn && !isAuthModalOpen && !recovery && (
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
          currentUserId={currentUserId}
          onClose={() => setSelectedExpense(null)}
          onDelete={handleDeleteExpense}
          onUpdate={handleUpdateExpense}
        />
      )}

      {recovery && <PasswordRecovery token={recovery.token} initialEmail={recovery.email}
        onPasswordUpdated={clearAccount}
        onClose={() => { setRecovery(null); setIsAuthModalOpen(!currentUser); }} />}
      {showAuth && <AuthModal
        onGoogleRedirect={() => rememberAction(action)}
        externalError={authError}
        onForgotPassword={() => { setAction(null); setIsAuthModalOpen(false); setRecovery({ token: null, email: currentUser?.email }); }}
        isOpen
        currentUser={currentUser}
        onClose={() => {
          setIsAuthModalOpen(false);
          setAction(null);
          rememberAction(null);
          setAuthError('');
        }}
        onSelectUser={(u) => {
          setIsAuthModalOpen(false);
          rememberAction(null);
          setAuthError('');
          if (u) setCurrentUser(u);
          else clearAccount();
        }}
      />}
    </div>
  );
};

export default App;
