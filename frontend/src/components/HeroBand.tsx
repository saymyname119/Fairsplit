import { ArrowDownLeft, ArrowUpRight, ArrowRight, PlusCircle, Receipt, Users } from 'lucide-react';
import type { Group, User } from '../api/client';
import { formatMoney } from '../utils/currency';

interface HeroBandProps {
  isLoading: boolean;
  currentGroup: Group | null;
  currentUser: User | null;
  userNetBalance: number;
  totalExpensesAmount: number;
  expensesCount: number;
  summaryAvailable: boolean;
  onOpenExpenseModal: () => void;
  onOpenGroupModal: () => void;
}

export function HeroBand({
  isLoading, currentGroup, currentUser, userNetBalance, totalExpensesAmount,
  expensesCount, summaryAvailable, onOpenExpenseModal, onOpenGroupModal,
}: HeroBandProps) {
  const isOwed = userNetBalance > 0;
  const owes = userNetBalance < 0;
  const currency = currentGroup?.currency;
  const memberCount = currentGroup?.members.length ?? 0;
  const balanceLabel = isOwed ? 'You are owed' : owes ? 'You owe' : 'Your balance';

  if (!currentGroup) return (
    <section className={`hero-band ${!currentUser ? 'welcome' : ''}`}>
      <div className="app-container hero-intro">
        <div>
          <h1 className="display-xl">Expenses divided,<br />
            <em>friendships multiplied.</em>
          </h1>
          <p className="body-md">Keep shared expenses organized, see who owes what, and settle up with your group.</p>
          <div className="hero-actions">
            <button onClick={onOpenGroupModal} className="btn btn-primary"><Users size={16} /> Create Group</button>
            {!currentUser && <a className="btn btn-secondary" href="/demo">Try demo <ArrowRight size={16} /></a>}
          </div>
        </div>
        {!isLoading && !currentUser && <div className="sample-expense card-white">
          <div className="caption-uppercase"><Receipt size={16} /> Example split · Weekend Trip</div>
          <h2>Dinner <span className="font-mono">$30.00</span></h2>
          <p className="body-sm">Alex paid for dinner. Sam had two shares.</p>
          <div className="share-bar" aria-hidden="true" />
          <div>Alex · 1 share <span className="font-mono">$10.00</span></div>
          <div>Sam · 2 shares <span className="font-mono">$20.00</span></div>
          <div className="sample-balance">Sam owes Alex <strong className="font-mono">$20.00</strong></div>
        </div>}
      </div>
    </section>
  );

  return (
    <section className="hero-band">
      <div className="app-container group-summary">
        <div>
          <span className="caption-uppercase">Current group · {memberCount} {memberCount === 1 ? 'member' : 'members'} · {currency}</span>
          <h1 className="display-lg">{currentGroup.name}</h1>
          <div className="hero-actions">
            <button onClick={onOpenExpenseModal} className="btn btn-primary">
              <PlusCircle size={16} /> {memberCount === 1 ? 'Add Members' : 'Record Expense'}
            </button>
            <button onClick={onOpenGroupModal} className="btn btn-secondary"><Users size={16} /> Create Group</button>
          </div>
        </div>
        <div className="group-metrics card-cream">
          <div>
            <span className="caption">
              {isOwed ? <ArrowDownLeft size={16} /> : owes ? <ArrowUpRight size={16} /> : <Receipt size={16} />}
              {balanceLabel}
            </span>
            <strong className={`font-mono ${isOwed ? 'credit' : owes ? 'debit' : ''}`}>
              {summaryAvailable ? formatMoney(Math.abs(userNetBalance), currency) : '—'}
            </strong>
            <span className="caption">{summaryAvailable && (isOwed || owes ? 'After payments' : 'Settled up')}</span>
          </div>
          <div>
            <span className="caption"><Receipt size={16} /> Group spending</span>
            <strong className="font-mono">{summaryAvailable ? formatMoney(totalExpensesAmount, currency) : '—'}</strong>
            <span className="caption">{summaryAvailable && `${expensesCount} ${expensesCount === 1 ? 'expense' : 'expenses'}`}</span>
          </div>
        </div>
      </div>
    </section>
  );
}
