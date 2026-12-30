import { currencySymbol, formatMoney } from '../utils/currency';
import { inputUnits, readSplit } from '../utils/expenseInputs';
import React, { useState } from 'react';
import {
  X, Trash2, Pencil, CheckCircle2, AlertCircle, Calendar,
  Receipt, Users, ArrowRight,
} from 'lucide-react';
import type { Expense, Group, SplitStrategy, SplitItem } from '../api/client';

type CustomStrategy = Exclude<SplitStrategy, 'EQUAL'>;
const splitValueField = { EXACT: 'amount', PERCENTAGE: 'percentage', SHARE: 'share' } as const;
const splitValueLabel = { EXACT: 'Exact amount', PERCENTAGE: 'Percentage', SHARE: 'Share weight' } as const;

interface ExpenseDetailModalProps {
  expense: Expense;
  group: Group;
  currentUserId?: string;
  onClose: () => void;
  onDelete: (expenseId: string) => Promise<void>;
  onUpdate: (expenseId: string, updates: {
    description?: string;
    amount?: number;
    paid_by_id?: string;
    split_strategy?: SplitStrategy;
    splits?: SplitItem[];
  }) => Promise<void>;
}

export const ExpenseDetailModal: React.FC<ExpenseDetailModalProps> = ({
  expense,
  group,
  currentUserId,
  onClose,
  onDelete,
  onUpdate,
}) => {
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Edit form state
  const [description, setDescription] = useState('');
  const [amountStr, setAmountStr] = useState('');
  const [paidById, setPaidById] = useState('');
  const [splitStrategy, setSplitStrategy] = useState<SplitStrategy>('EQUAL');
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [splitValues, setSplitValues] = useState<Record<CustomStrategy, Record<string, string>>>(
    { EXACT: {}, PERCENTAGE: {}, SHARE: {} },
  );

  const startEditing = () => {
    setDescription(expense.description);
    setAmountStr(String(expense.amount));
    setPaidById(expense.paid_by_id);
    setSplitStrategy(expense.split_strategy);
    setSelectedUserIds(expense.splits.map(s => s.user_id));
    setSplitValues({
      EXACT: Object.fromEntries(expense.splits.map(s => [s.user_id, String(s.amount ?? '')])),
      PERCENTAGE: Object.fromEntries(expense.splits.map(s => [s.user_id, String(s.percentage ?? '')])),
      SHARE: Object.fromEntries(expense.splits.map(s => [s.user_id, String(s.share ?? 1)])),
    });
    setMode('edit');
    setConfirmDelete(false);
    setErrorMsg(null);
  };
  const canEdit = expense.paid_by_id === currentUserId || group.members.some(
    member => member.user_id === currentUserId && member.role === 'admin'
  );
  const dateStr = expense.created_at ? new Date(expense.created_at).toLocaleDateString('en-US', {
    weekday: 'short', month: 'long', day: 'numeric', year: 'numeric',
  }) : '—';
  const amount = parseFloat(amountStr) || 0;
  const getMemberName = (userId: string) =>
    group.members.find((m) => m.user_id === userId)?.user.name || 'Former member';
  const payerName = expense.paid_by?.name || getMemberName(expense.paid_by_id);
  const displayedUsers = [...new Set([...group.members.map((member) => member.user_id),
    ...expense.splits.map((split) => split.user_id)])];
  const splitInput = readSplit(splitStrategy, splitStrategy === 'EQUAL' ? selectedUserIds : displayedUsers,
    splitStrategy === 'EQUAL' ? {} : Object.fromEntries(displayedUsers.map(id => [id, splitValues[splitStrategy][id] ?? '0'])),
    amount);
  const splitValueTotal = splitInput.total ?? 0;

  const toggleUserEqual = (userId: string) => {
    if (selectedUserIds.includes(userId)) {
      if (selectedUserIds.length > 1) setSelectedUserIds(selectedUserIds.filter((id) => id !== userId));
    } else {
      setSelectedUserIds([...selectedUserIds, userId]);
    }
  };

  const handleDelete = async () => {
    setLoading(true);
    try {
      await onDelete(expense.id);
      onClose();
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Could not delete this expense.');
    } finally {
      setLoading(false);
    }
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!description.trim()) { setErrorMsg('Description is required.'); return; }
    if (amount <= 0 || inputUnits(amount) === null) {
      setErrorMsg('Enter a positive amount with up to four decimal places.');
      return;
    }
    const { splits, error } = splitInput;
    if (error) {
      setErrorMsg(error);
      return;
    }
    const field = splitStrategy === 'EQUAL' ? null : splitValueField[splitStrategy];
    const matchesExistingValues = !field || splits.every(split =>
      expense.splits.find(existing => existing.user_id === split.user_id)?.[field] === split[field]);
    const hasSplitChanges = splitStrategy !== expense.split_strategy || !matchesExistingValues
      || splits.length !== expense.splits.length
      || splits.some((split) => !expense.splits.some((old) => old.user_id === split.user_id));
    const saveSplit = hasSplitChanges || amount !== expense.amount;
    setLoading(true);
    try {
      await onUpdate(expense.id, {
        description, amount, paid_by_id: paidById,
        ...(saveSplit ? { split_strategy: splitStrategy, splits } : {}),
      });
      setMode('view');
    } catch (error) {
      setErrorMsg(error instanceof Error ? error.message : 'Failed to update expense. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div
        className="modal-content"
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: '520px', padding: 0, overflowWrap: 'anywhere' }}
      >
        {/* Header bar */}
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          padding: '20px 24px 16px',
          borderBottom: '1px solid var(--color-hairline)',
          background: 'var(--color-surface-soft)',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{
              width: '36px', height: '36px', borderRadius: 'var(--radius-md)',
              backgroundColor: 'rgba(204,120,92,0.12)',
              color: 'var(--color-primary)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}>
              <Receipt size={18} />
            </div>
            <div>
              <div style={{ fontSize: '11px', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '1px', color: 'var(--color-muted)', marginBottom: '1px' }}>
                Expense · {group.name}
              </div>
              <div style={{ fontSize: '15px', fontWeight: 600, color: 'var(--color-ink)' }}>
                {mode === 'edit' ? 'Edit Expense' : expense.description}
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            {canEdit && mode === 'view' && (
              <button
                onClick={startEditing}
                className="btn-icon-circular"
                title="Edit expense"
                style={{ color: 'var(--color-primary)' }}
              >
                <Pencil size={15} />
              </button>
            )}
            <button onClick={onClose} className="btn-icon-circular" title="Close">
              <X size={16} />
            </button>
          </div>
        </div>

        <div style={{ padding: '24px', maxHeight: '75vh', overflowY: 'auto' }}>
          {/* VIEW MODE */}
          {mode === 'view' && (
            <>
              {/* Big amount */}
              <div style={{ textAlign: 'center', marginBottom: '28px', padding: '20px 0' }}>
                <div className="font-mono" style={{
                  fontSize: '42px', fontWeight: 700, letterSpacing: '-1px',
                  color: 'var(--color-ink)',
                }}>
                  {formatMoney(expense.amount, group.currency)}
                </div>
                <div style={{ fontSize: '13px', color: 'var(--color-muted)', marginTop: '4px' }}>
                  {expense.currency}
                </div>
              </div>

              {/* Meta row */}
              <div style={{
                display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '24px',
              }}>
                <div style={{
                  padding: '14px 16px', borderRadius: 'var(--radius-md)',
                  backgroundColor: 'var(--color-surface-soft)', border: '1px solid var(--color-hairline)',
                }}>
                  <div style={{ fontSize: '11px', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.8px', color: 'var(--color-muted)', marginBottom: '6px' }}>
                    Paid by
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <div style={{
                      width: '24px', height: '24px', borderRadius: '50%',
                      backgroundColor: 'var(--color-primary)', color: '#fff',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontSize: '11px', fontWeight: 700, flexShrink: 0,
                    }}>
                      {payerName.charAt(0)}
                    </div>
                    <span style={{ fontSize: '14px', fontWeight: 600, color: 'var(--color-ink)' }}>
                      {payerName}
                    </span>
                  </div>
                </div>

                <div style={{
                  padding: '14px 16px', borderRadius: 'var(--radius-md)',
                  backgroundColor: 'var(--color-surface-soft)', border: '1px solid var(--color-hairline)',
                }}>
                  <div style={{ fontSize: '11px', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.8px', color: 'var(--color-muted)', marginBottom: '6px' }}>
                    Date
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Calendar size={14} style={{ color: 'var(--color-muted)' }} />
                    <span style={{ fontSize: '13px', color: 'var(--color-ink)' }}>{dateStr}</span>
                  </div>
                </div>
              </div>

              {/* Split strategy badge */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px' }}>
                <Users size={14} style={{ color: 'var(--color-muted)' }} />
                <span style={{ fontSize: '12px', color: 'var(--color-muted)' }}>Split method:</span>
                <span style={{
                  display: 'inline-flex', alignItems: 'center', padding: '3px 10px',
                  borderRadius: 'var(--radius-pill)', fontSize: '11px', fontWeight: 700,
                  textTransform: 'uppercase', letterSpacing: '0.8px',
                  backgroundColor: 'var(--color-surface-cream-strong)', color: 'var(--color-ink)',
                  border: '1px solid var(--color-hairline)',
                }}>
                  {expense.split_strategy}
                </span>
              </div>

              {/* Splits breakdown */}
              <div style={{ marginBottom: '24px' }}>
                <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--color-muted)', textTransform: 'uppercase', letterSpacing: '0.8px', marginBottom: '10px' }}>
                  Split Breakdown
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {expense.splits.map((split, idx) => {
                    const name = getMemberName(split.user_id);
                    const isPayer = split.user_id === expense.paid_by_id;
                    const pct = split.percentage ?? Number(((split.amount || 0) / expense.amount * 100).toFixed(2));
                    return (
                      <div key={idx} style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                        padding: '10px 14px', borderRadius: 'var(--radius-sm)',
                        backgroundColor: isPayer ? 'rgba(204,120,92,0.06)' : 'var(--color-canvas)',
                        border: `1px solid ${isPayer ? 'rgba(204,120,92,0.2)' : 'var(--color-hairline)'}`,
                      }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                          <div style={{
                            width: '28px', height: '28px', borderRadius: '50%',
                            backgroundColor: isPayer ? 'var(--color-primary)' : 'var(--color-surface-card)',
                            color: isPayer ? '#fff' : 'var(--color-ink)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            fontSize: '11px', fontWeight: 700,
                          }}>
                            {name.charAt(0)}
                          </div>
                          <div>
                            <span style={{ fontSize: '13px', fontWeight: 600, color: 'var(--color-ink)' }}>{name}</span>
                            {isPayer && (
                              <span style={{ fontSize: '10px', color: 'var(--color-primary)', marginLeft: '6px', fontWeight: 600 }}>paid</span>
                            )}
                          </div>
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <div className="font-mono" style={{ fontSize: '14px', fontWeight: 700, color: 'var(--color-ink)' }}>
                            {formatMoney(split.amount || 0, group.currency)}
                          </div>
                          <div style={{ fontSize: '11px', color: 'var(--color-muted)' }}>
                            {split.share != null ? `${split.share} ${split.share === 1 ? 'share' : 'shares'}` : `${pct}%`}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Arrow from payer to others */}
                <div style={{
                  display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap',
                  padding: '12px 14px', borderRadius: 'var(--radius-md)',
                  backgroundColor: 'rgba(204,120,92,0.06)', border: '1px solid rgba(204,120,92,0.15)',
                  marginBottom: '24px', fontSize: '13px', color: 'var(--color-muted)',
                }}>
                  <span style={{ fontWeight: 600, color: 'var(--color-ink)' }}>
                    {expense.paid_by?.name || getMemberName(expense.paid_by_id)}
                  </span>
                  <ArrowRight size={13} style={{ color: 'var(--color-primary)' }} />
                  <span>
                    paid {formatMoney(expense.amount, group.currency)} for {expense.splits.length} people
                  </span>
                </div>
              {/* Delete section */}
              {errorMsg && <p role="alert">{errorMsg}</p>}
              {canEdit && (
                confirmDelete ? (
                  <div style={{
                    padding: '16px', borderRadius: 'var(--radius-md)',
                    backgroundColor: 'rgba(198,69,69,0.06)', border: '1px solid rgba(198,69,69,0.2)',
                  }}>
                    <div style={{ fontSize: '14px', fontWeight: 600, color: 'var(--color-error)', marginBottom: '12px' }}>
                      Delete this expense permanently?
                    </div>
                    <p style={{ fontSize: '13px', color: 'var(--color-body)', marginBottom: '14px' }}>
                      This will remove <strong>"{expense.description}"</strong> and recalculate all balances.
                    </p>
                    <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                      <button onClick={() => { setConfirmDelete(false); setErrorMsg(null); }} className="btn btn-secondary" style={{ height: '32px' }}>
                        Keep it
                      </button>
                      <button
                        onClick={handleDelete}
                        disabled={loading}
                        className="btn"
                        style={{
                          height: '32px', backgroundColor: 'var(--color-error)',
                          color: '#fff', border: 'none',
                        }}
                      >
                        {loading ? 'Deleting…' : 'Yes, Delete'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    onClick={() => setConfirmDelete(true)}
                    style={{
                      display: 'flex', alignItems: 'center', gap: '6px',
                      width: '100%', padding: '10px 14px',
                      borderRadius: 'var(--radius-md)', cursor: 'pointer',
                      background: 'none', border: '1px dashed rgba(198,69,69,0.3)',
                      color: 'var(--color-error)', fontSize: '13px', fontWeight: 500,
                      transition: 'all 0.15s ease',
                    }}
                    onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.backgroundColor = 'rgba(198,69,69,0.06)'; }}
                    onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.backgroundColor = 'transparent'; }}
                  >
                    <Trash2 size={14} />
                    Delete this expense
                  </button>
                )
              )}
            </>
          )}

          {/* EDIT MODE */}
          {mode === 'edit' && (
            <form onSubmit={handleUpdate}>
              {errorMsg && (
                <div style={{
                  display: 'flex', alignItems: 'center', gap: '8px',
                  backgroundColor: 'rgba(198,69,69,0.1)', border: '1px solid var(--color-error)',
                  color: 'var(--color-error)', padding: '10px 14px',
                  borderRadius: 'var(--radius-md)', fontSize: '13px', marginBottom: '18px',
                }}>
                  <AlertCircle size={15} />
                  <span>{errorMsg}</span>
                </div>
              )}

              {/* Description */}
              <div className="form-group">
                <label className="form-label">Description</label>
                <input
                  type="text"
                  className="text-input"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  autoFocus
                />
              </div>

              {/* Amount & Paid By */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.4fr', gap: '14px', marginBottom: '18px' }}>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label">Amount ({group.currency})</label>
                  <div style={{ position: 'relative' }}>
                    <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--color-muted)', fontFamily: 'var(--font-mono)' }}>{currencySymbol(group.currency)}</span>
                    <input
                      type="number" step="0.0001" min="0.0001"
                      className="text-input font-mono"
                      style={{ paddingLeft: '26px' }}
                      value={amountStr}
                      onChange={(e) => setAmountStr(e.target.value)}
                    />
                  </div>
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label">Paid by</label>
                  <select className="select-input" value={paidById} onChange={(e) => setPaidById(e.target.value)}>
                    {group.members.map((m) => (
                      <option key={m.user_id} value={m.user_id}>{m.user.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Split Strategy */}
              <div style={{ marginBottom: '16px' }}>
                <label className="form-label" style={{ marginBottom: '8px', display: 'block' }}>How to split</label>
                <div style={{
                  display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '4px',
                  backgroundColor: 'var(--color-surface-soft)', padding: '3px',
                  borderRadius: 'var(--radius-md)',
                }}>
                  {(['EQUAL', 'EXACT', 'PERCENTAGE', 'SHARE'] as SplitStrategy[]).map((strat) => (
                    <button
                      key={strat} type="button"
                      onClick={() => setSplitStrategy(strat)}
                      style={{
                        padding: '7px 4px', fontSize: '11px', fontWeight: 600,
                        border: 'none', borderRadius: 'var(--radius-sm)', cursor: 'pointer',
                        backgroundColor: splitStrategy === strat ? 'var(--color-canvas)' : 'transparent',
                        color: splitStrategy === strat ? 'var(--color-primary)' : 'var(--color-muted)',
                        boxShadow: splitStrategy === strat ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
                      }}
                    >
                      {strat}
                    </button>
                  ))}
                </div>
              </div>

              {/* Split sub-form */}
              <div style={{
                backgroundColor: 'var(--color-surface-card)', border: '1px solid var(--color-hairline)',
                borderRadius: 'var(--radius-md)', padding: '14px', marginBottom: '22px',
              }}>
                {splitStrategy === 'EQUAL' && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px' }}>
                      <span className="caption" style={{ color: 'var(--color-muted)' }}>Select who splits equally:</span>
                      {amount > 0 && selectedUserIds.length > 0 && (
                        <span className="caption font-mono" style={{ color: 'var(--color-primary)', fontWeight: 600 }}>
                          {formatMoney(amount / selectedUserIds.length, group.currency)} / person
                        </span>
                      )}
                    </div>
                    {displayedUsers.map((userId) => {
                      const isSelected = selectedUserIds.includes(userId);
                      return (
                        <div
                          key={userId}
                          onClick={() => toggleUserEqual(userId)}
                          style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                            padding: '8px 12px', borderRadius: 'var(--radius-sm)', cursor: 'pointer',
                            backgroundColor: 'var(--color-canvas)',
                            border: `1px solid ${isSelected ? 'var(--color-primary)' : 'var(--color-hairline)'}`,
                          }}
                        >
                          <span style={{ fontSize: '13px', fontWeight: 500 }}>{getMemberName(userId)}</span>
                          {isSelected
                            ? <CheckCircle2 size={16} style={{ color: 'var(--color-primary)' }} />
                            : <div style={{ width: '16px', height: '16px', borderRadius: '50%', border: '1.5px solid var(--color-hairline)' }} />
                          }
                        </div>
                      );
                    })}
                  </div>
                )}

                {splitStrategy !== 'EQUAL' && (
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '10px' }}>
                      <span className="caption" style={{ color: 'var(--color-muted)' }}>
                        {splitValueLabel[splitStrategy]} per member
                      </span>
                      {splitStrategy !== 'SHARE' && (
                        <span className="caption font-mono">
                          Remaining: {splitStrategy === 'EXACT'
                            ? formatMoney(amount - splitValueTotal, group.currency)
                            : `${Number((100 - splitValueTotal).toFixed(4))}%`}
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      {displayedUsers.map((userId) => (
                        <label key={userId} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                          <span style={{ fontSize: '13px' }}>{getMemberName(userId)}</span>
                          <input
                            type="number" step="0.0001" min="0" placeholder="0"
                            aria-label={`${splitValueLabel[splitStrategy]} for ${getMemberName(userId)}`}
                            className="text-input font-mono"
                            style={{ width: '110px', height: '32px', fontSize: '12px' }}
                            value={splitValues[splitStrategy][userId] ?? ''}
                            onChange={(event) => {
                              const value = event.target.value;
                              setSplitValues((previous) => ({
                                ...previous,
                                [splitStrategy]: { ...previous[splitStrategy], [userId]: value },
                              }));
                            }}
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px' }}>
                <button type="button" onClick={() => { setMode('view'); setErrorMsg(null); }} className="btn btn-secondary">
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={loading}>
                  {loading ? 'Saving…' : 'Save Changes'}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
