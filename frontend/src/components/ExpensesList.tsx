import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Receipt, Search } from 'lucide-react';
import type { Expense, ExpenseHistory, Group, HistoryQuery } from '../api/client';
import type { Workspace } from '../api/demo';
import { formatMoney } from '../utils/currency';

export const HISTORY_PAGE_SIZE = 20;

interface ExpensesListProps {
  api: Workspace;
  group: Group;
  initialPage: ExpenseHistory;
  onOpenNewExpense: () => void;
  onSelectExpense: (expense: Expense) => void;
}

export function ExpensesList({ api, group, initialPage, onOpenNewExpense, onSelectExpense }: ExpensesListProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [query, setQuery] = useState<HistoryQuery>({});
  const [page, setPage] = useState<ExpenseHistory | null>(initialPage);
  const [failed, setFailed] = useState(false);
  const { search = '', paidById = '', offset = 0 } = query;
  const filtered = !!search.trim() || !!paidById;
  const payerName = (id: string) => group.members.find(member => member.user_id === id)?.user.name || 'Former member';

  function changeQuery(next: HistoryQuery) {
    setQuery(next);
    setPage(!next.search?.trim() && !next.paidById && !next.offset ? initialPage : null);
    setFailed(false);
  }

  useEffect(() => {
    if (!filtered && !offset) return;
    let active = true;
    const timer = window.setTimeout(() => {
      api.getExpenseHistory(group.id, { ...query, limit: HISTORY_PAGE_SIZE }).then(result => {
        if (active) setPage(result);
      }).catch(() => { if (active) setFailed(true); });
    }, search && !offset ? 250 : 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [api, group.id, filtered, offset, query, search]);

  function moveTo(nextOffset: number) {
    changeQuery({ ...query, offset: nextOffset });
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: 'start' });
  }

  return (
    <section className="expense-history" aria-labelledby="expenses-heading">
      <div className="history-header">
        <h2 ref={heading} id="expenses-heading" tabIndex={-1}><Receipt size={18} /> Expenses</h2>
        <button onClick={onOpenNewExpense} className="btn btn-primary">+ Add Expense</button>
      </div>

      {initialPage.totalCount > 0 && (
        <div className="history-filters">
          <label>
            <Search size={16} />
            <input type="search" className="text-input" placeholder="Search expenses…" aria-label="Search expenses"
              value={search} maxLength={500} onChange={e => changeQuery({ paidById, search: e.target.value })} />
          </label>
          <select className="select-input" aria-label="Filter by payer" value={paidById}
            onChange={e => changeQuery({ search, paidById: e.target.value })}>
            <option value="">All payers</option>
            {initialPage.payerIds.map(id => <option key={id} value={id}>{payerName(id)}</option>)}
          </select>
          {filtered && <button onClick={() => changeQuery({})} className="btn btn-secondary">Clear</button>}
        </div>
      )}

      {failed ? (
        <div className="inline-message" role="alert">
          Could not load expenses.
          <button className="btn btn-secondary" onClick={() => changeQuery({ ...query })}>Retry</button>
        </div>
      ) : !page ? <p role="status">Loading expenses…</p> : !initialPage.totalCount ? (
        <div className="card-white history-empty">
          <h3>No expenses recorded yet</h3>
          <p className="body-sm">{group.members.length === 1
            ? 'Add a second member to split your first expense.'
            : 'Record your first shared expense to start tracking balances.'}</p>
          <button onClick={onOpenNewExpense} className="btn btn-primary">
            {group.members.length === 1 ? 'Add Members' : 'Record First Expense'}
          </button>
        </div>
      ) : (
        <>
          {page.items.length === 0 ? (
            <div className="card-white history-empty" role="status">
              <h3>No matching expenses</h3>
              <p className="body-sm">Try another search or clear the filters.</p>
            </div>
          ) : (
            <div className="expense-rows">
              {page.items.map(expense => (
                <button type="button" key={expense.id} className="expense-row" onClick={() => onSelectExpense(expense)}>
                  <span>
                    <strong>{expense.description}</strong>
                    <span className="badge badge-cream">{expense.split_strategy.toLowerCase()}</span>
                    <span className="expense-meta">
                      Paid by {payerName(expense.paid_by_id)}
                      {expense.created_at && ' · ' + new Date(expense.created_at).toLocaleDateString(undefined, {
                        month: 'short', day: 'numeric', year: 'numeric',
                      })}
                      {' · '}{expense.splits.length} participants
                    </span>
                  </span>
                  <span className="font-mono">{formatMoney(expense.amount, group.currency)}</span>
                  <ChevronRight size={16} />
                </button>
              ))}
            </div>
          )}
          {(filtered || offset > 0 || page.matchingCount > page.items.length) && (
            <div className="history-pages">
              <span className="body-sm" role="status">
                {page.items.length > 0 && `${offset + 1}–${offset + page.items.length} of `}
                {page.matchingCount} {page.matchingCount === 1 ? 'expense' : 'expenses'}
              </span>
              {offset > 0 && <button className="btn btn-secondary" onClick={() => moveTo(Math.max(0, offset - HISTORY_PAGE_SIZE))}>
                <ChevronLeft size={14} /> Newer
              </button>}
              {offset + page.items.length < page.matchingCount && <button className="btn btn-secondary"
                onClick={() => moveTo(offset + HISTORY_PAGE_SIZE)}>Older <ChevronRight size={14} /></button>}
            </div>
          )}
        </>
      )}
    </section>
  );
}
