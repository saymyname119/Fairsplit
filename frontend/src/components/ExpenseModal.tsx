import { formatMoney, currencySymbol } from '../utils/currency';
import { inputUnits, readSplit } from '../utils/expenseInputs';
import React, { useState } from 'react';
import { X, CheckCircle2, AlertCircle } from 'lucide-react';
import { splitStrategies, type ExpensePreview, type Group, type SplitStrategy, type SplitItem } from '../api/client';

interface ExpenseModalProps {
  group: Group;
  currentUserId?: string;
  isOpen: boolean;
  onClose: () => void;
  onPreview: (text: string) => Promise<ExpensePreview>;
  onSubmit: (expenseData: {
    description: string;
    amount: number;
    currency: string;
    paid_by_id: string;
    split_strategy: SplitStrategy;
    splits: SplitItem[];
  }) => Promise<void> | void;
}

export function ExpenseModal({ isOpen, ...props }: ExpenseModalProps) {
  return isOpen ? <ExpenseForm key={props.group.id} {...props} /> : null;
}

const ExpenseForm: React.FC<Omit<ExpenseModalProps, 'isOpen'>> = ({
  group,
  currentUserId,
  onClose,
  onPreview,
  onSubmit,
}) => {
  const [aiText, setAiText] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [preview, setPreview] = useState<ExpensePreview | null>(null);
  const [description, setDescription] = useState('');
  const [amountStr, setAmountStr] = useState('');
  const [paidById, setPaidById] = useState(currentUserId || group.members[0]?.user_id || '');
  const [splitStrategy, setSplitStrategy] = useState<SplitStrategy>('EQUAL');

  // Equal strategy state: array of selected user IDs
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>(
    group.members.map((m) => m.user_id)
  );

  // Exact amounts mapping
  const [exactAmounts, setExactAmounts] = useState<Record<string, string>>({});

  // Percentages mapping
  const [percentages, setPercentages] = useState<Record<string, string>>(() => {
    const count = group.members.length;
    const units = count ? Math.floor(1_000_000 / count) : 0;
    return Object.fromEntries(group.members.map((m, index) => {
      const percent = index === count - 1 ? 1_000_000 - units * index : units;
      return [m.user_id, String(percent / 10_000)];
    }));
  });

  // Shares mapping
  const [shares, setShares] = useState<Record<string, string>>({});

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const amount = Number(amountStr);
  const split = readSplit(
    splitStrategy,
    splitStrategy === 'EQUAL' ? selectedUserIds : group.members.map(m => m.user_id),
    { EQUAL: {}, EXACT: exactAmounts, PERCENTAGE: percentages, SHARE: shares }[splitStrategy],
    amount,
  );

  const toggleUserEqual = (userId: string) => {
    if (selectedUserIds.includes(userId)) {
      if (selectedUserIds.length > 1) {
        setSelectedUserIds(selectedUserIds.filter((id) => id !== userId));
      }
    } else {
      setSelectedUserIds([...selectedUserIds, userId]);
    }
  };

  const handleExactChange = (userId: string, val: string) => {
    setExactAmounts({ ...exactAmounts, [userId]: val });
  };

  const handlePercentageChange = (userId: string, val: string) => {
    setPercentages({ ...percentages, [userId]: val });
  };

  const handleShareChange = (userId: string, val: string) => {
    setShares({ ...shares, [userId]: val });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!description.trim()) {
      setErrorMsg('Please enter an expense description.');
      return;
    }
    if (amount <= 0 || inputUnits(amount) === null) {
      setErrorMsg('Enter a positive amount with up to four decimal places.');
      return;
    }
    if (split.error) {
      setErrorMsg(split.error);
      return;
    }

    setIsSubmitting(true);
    try {
      await onSubmit({
        description,
        amount,
        currency: group.currency,
        paid_by_id: paidById,
        split_strategy: splitStrategy,
        splits: split.splits,
      });
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to record expense. Please try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const parseText = async () => {
    setAiBusy(true); setErrorMsg(null); setPreview(null);
    try { setPreview(await onPreview(aiText)); }
    catch (err) { setErrorMsg(err instanceof Error ? err.message : 'Unable to parse expense.'); }
    finally { setAiBusy(false); }
  };
  const savePreview = async () => {
    if (!preview) return;
    setIsSubmitting(true); setErrorMsg(null);
    try {
      const splits = preview.participant_ids.map((user_id, index) => {
        const part = preview.splits.find(s => s.name.trim().toLowerCase() === preview.participant_names[index].trim().toLowerCase());
        const value = Number(part?.value);
        return {
          user_id,
          ...(preview.split_type === 'percent' ? { percentage: value } : {}),
          ...(preview.split_type === 'exact' ? { amount: value } : {}),
          ...(preview.split_type === 'share' ? { share: value } : {}),
        };
      });
      await onSubmit({ description: preview.description, amount: Number(preview.amount), currency: group.currency,
        paid_by_id: preview.paid_by_id, split_strategy: splitStrategies[preview.split_type], splits });
      onClose();
    } catch (err) { setErrorMsg(err instanceof Error ? err.message : 'Unable to save expense.'); }
    finally { setIsSubmitting(false); }
  };

  return (
    <div className="modal-overlay" onClick={isSubmitting ? undefined : onClose}>
      <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ padding: '32px' }}>
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px' }}>
          <div>
            <span className="caption-uppercase" style={{ color: 'var(--color-primary)' }}>
              {group.name}
            </span>
            <h2 style={{ fontFamily: 'var(--font-display)', fontSize: '26px', marginTop: '2px' }}>
              Add an Expense
            </h2>
          </div>
          <button onClick={onClose} disabled={isSubmitting} className="btn-icon-circular" aria-label="Close modal">
            <X size={18} />
          </button>
        </div>

        {errorMsg && (
          <div
            role="alert"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              backgroundColor: 'rgba(198, 69, 69, 0.1)',
              border: '1px solid var(--color-error)',
              color: 'var(--color-error)',
              padding: '10px 14px',
              borderRadius: 'var(--radius-md)',
              fontSize: '14px',
              marginBottom: '20px',
            }}
          >
            <AlertCircle size={16} />
            <span>{errorMsg}</span>
          </div>
        )}

        <section style={{ marginBottom: 24 }} aria-label="Describe an expense">
          <label className="form-label" htmlFor="ai-expense">Describe an expense</label>
          <textarea id="ai-expense" className="text-input" maxLength={1000} value={aiText} onChange={e => { setAiText(e.target.value); setPreview(null); }} placeholder="I paid 800 for dinner with Alex and Sam, split equally" disabled={aiBusy || isSubmitting} />
          <button type="button" className="btn btn-secondary" disabled={aiText.trim().length < 5 || aiBusy || isSubmitting} onClick={parseText}>{aiBusy ? 'Preparing preview...' : 'Preview expense'}</button>
          {preview && <div role="status" style={{ padding: 16 }}>
            <h3>Review before saving</h3>
            <p>{preview.description}: {group.currency} {preview.amount}</p>
            <p>Paid by {preview.paid_by_name}. Split {preview.split_type} between {preview.participant_names.join(', ')}.</p>
            {preview.splits.map(s => <p key={s.name}>{s.name}: {s.value}{preview.split_type === 'percent' ? '%' : preview.split_type === 'share' ? ' shares' : ` ${group.currency}`}</p>)}
            <button type="button" className="btn btn-primary" disabled={isSubmitting || aiBusy} onClick={savePreview}>Confirm &amp; save preview</button>
            <button type="button" className="btn btn-secondary" disabled={isSubmitting} onClick={() => setPreview(null)}>Discard preview</button>
          </div>}
        </section>
        <form onSubmit={handleSubmit}>
          {/* Description */}
          <div className="form-group">
            <label className="form-label">Expense Description</label>
            <input
              type="text"
              className="text-input"
              placeholder="e.g. Dinner, Groceries, Hotel booking"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              autoFocus
            />
          </div>

          {/* Amount & Paid By Row */}
          <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1.5fr', gap: '16px', marginBottom: '20px' }}>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">Total Amount ({group.currency})</label>
              <div style={{ position: 'relative' }}>
                <span
                  style={{
                    position: 'absolute',
                    left: '12px',
                    top: '50%',
                    transform: 'translateY(-50%)',
                    color: 'var(--color-muted)',
                    fontFamily: 'var(--font-mono)',
                  }}
                >
                  {currencySymbol(group.currency)}
                </span>
                <input
                  type="number"
                  step="0.0001"
                  min="0.0001"
                  required
                  className="text-input font-mono"
                  placeholder="0.00"
                  style={{ paddingLeft: '28px' }}
                  value={amountStr}
                  onChange={(e) => setAmountStr(e.target.value)}
                />
              </div>
            </div>

            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">Paid by</label>
              <select
                className="select-input"
                value={paidById}
                onChange={(e) => setPaidById(e.target.value)}
              >
                {group.members.map((m) => (
                  <option key={m.user_id} value={m.user_id}>
                    {m.user.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Split Strategy Tabs */}
          <div style={{ marginBottom: '18px' }}>
            <label className="form-label" style={{ marginBottom: '8px', display: 'block' }}>
              How to split
            </label>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(4, 1fr)',
                gap: '6px',
                backgroundColor: 'var(--color-surface-soft)',
                padding: '4px',
                borderRadius: 'var(--radius-md)',
              }}
            >
              {(['EQUAL', 'EXACT', 'PERCENTAGE', 'SHARE'] as SplitStrategy[]).map((strat) => (
                <button
                  key={strat}
                  type="button"
                  onClick={() => setSplitStrategy(strat)}
                  style={{
                    padding: '8px 4px',
                    fontSize: '12px',
                    fontWeight: 600,
                    border: 'none',
                    borderRadius: 'var(--radius-sm)',
                    cursor: 'pointer',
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

          {/* Dynamic Strategy Sub-Forms */}
          <div
            style={{
              backgroundColor: 'var(--color-surface-card)',
              border: '1px solid var(--color-hairline)',
              borderRadius: 'var(--radius-md)',
              padding: '16px',
              marginBottom: '24px',
            }}
          >
            {splitStrategy === 'EQUAL' && (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '10px' }}>
                  <span className="caption" style={{ color: 'var(--color-body)' }}>
                    Split equally among ({selectedUserIds.length} people):
                  </span>
                  <span className="caption font-mono" style={{ color: 'var(--color-primary)', fontWeight: 600 }}>
                    {amount > 0 && selectedUserIds.length > 0
                      ? `${formatMoney(amount / selectedUserIds.length, group.currency)} / person`
                      : `${formatMoney(0, group.currency)} / person`}
                  </span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {group.members.map((m) => {
                    const isSelected = selectedUserIds.includes(m.user_id);
                    return (
                      <div
                        key={m.user_id}
                        onClick={() => toggleUserEqual(m.user_id)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          padding: '8px 12px',
                          backgroundColor: 'var(--color-canvas)',
                          borderRadius: 'var(--radius-sm)',
                          cursor: 'pointer',
                          border: isSelected ? '1px solid var(--color-primary)' : '1px solid var(--color-hairline)',
                        }}
                      >
                        <span style={{ fontSize: '14px', fontWeight: 500, color: 'var(--color-ink)' }}>
                          {m.user.name}
                        </span>
                        {isSelected ? (
                          <CheckCircle2 size={18} style={{ color: 'var(--color-primary)' }} />
                        ) : (
                          <div
                            style={{
                              width: '18px',
                              height: '18px',
                              borderRadius: '50%',
                              border: '1px solid var(--color-hairline)',
                            }}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {splitStrategy === 'EXACT' && (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '12px' }}>
                  <span className="caption" style={{ color: 'var(--color-body)' }}>
                    Specify exact amount per member:
                  </span>
                  <span
                    className="caption font-mono"
                    style={{
                      color: split.error ? 'var(--color-error)' : 'var(--color-success)',
                      fontWeight: 600,
                    }}
                  >
                    Remaining: {split.total === null ? '—' : formatMoney(amount - split.total, group.currency)}
                  </span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {group.members.map((m) => (
                    <div
                      key={m.user_id}
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
                    >
                      <span style={{ fontSize: '14px', color: 'var(--color-ink)' }}>{m.user.name}</span>
                      <div style={{ position: 'relative', width: '120px' }}>
                        <span
                          style={{
                            position: 'absolute',
                            left: '8px',
                            top: '50%',
                            transform: 'translateY(-50%)',
                            color: 'var(--color-muted)',
                            fontSize: '13px',
                          }}
                        >
                          {currencySymbol(group.currency)}
                        </span>
                        <input
                          type="number"
                          step="0.0001"
                          min="0"
                          aria-label={`Exact amount for ${m.user.name}`}
                          placeholder="0.00"
                          className="text-input font-mono"
                          style={{ height: '34px', paddingLeft: '22px', fontSize: '13px' }}
                          value={exactAmounts[m.user_id] || ''}
                          onChange={(e) => handleExactChange(m.user_id, e.target.value)}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {splitStrategy === 'PERCENTAGE' && (
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '12px' }}>
                  <span className="caption" style={{ color: 'var(--color-body)' }}>
                    Specify percentage per member:
                  </span>
                  <span
                    className="caption font-mono"
                    style={{
                      color: split.error ? 'var(--color-error)' : 'var(--color-success)',
                      fontWeight: 600,
                    }}
                  >
                    Total: {split.total === null ? '—' : `${split.total}%`} / 100%
                  </span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {group.members.map((m) => (
                    <div
                      key={m.user_id}
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
                    >
                      <span style={{ fontSize: '14px', color: 'var(--color-ink)' }}>{m.user.name}</span>
                      <div style={{ position: 'relative', width: '100px' }}>
                        <input
                          type="number"
                          step="0.0001"
                          min="0"
                          max="100"
                          aria-label={`Percentage for ${m.user.name}`}
                          placeholder="0.0"
                          className="text-input font-mono"
                          style={{ height: '34px', paddingRight: '22px', fontSize: '13px' }}
                          value={percentages[m.user_id] || ''}
                          onChange={(e) => handlePercentageChange(m.user_id, e.target.value)}
                        />
                        <span
                          style={{
                            position: 'absolute',
                            right: '8px',
                            top: '50%',
                            transform: 'translateY(-50%)',
                            color: 'var(--color-muted)',
                            fontSize: '13px',
                          }}
                        >
                          %
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {splitStrategy === 'SHARE' && (
              <div>
                <div style={{ marginBottom: '12px' }}>
                  <span className="caption" style={{ color: 'var(--color-body)' }}>
                    Enter shares for each person. Use 0 to exclude someone.
                  </span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {group.members.map((m) => (
                    <div
                      key={m.user_id}
                      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}
                    >
                      <span style={{ fontSize: '14px', color: 'var(--color-ink)' }}>{m.user.name}</span>
                      <div style={{ width: '80px' }}>
                        <input
                          type="number"
                          step="0.0001"
                          min="0"
                          required
                          aria-label={`Share weight for ${m.user.name}`}
                          className="text-input font-mono"
                          style={{ height: '34px', fontSize: '13px' }}
                          value={shares[m.user_id] ?? '1'}
                          onChange={(e) => handleShareChange(m.user_id, e.target.value)}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Action Buttons */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px' }}>
            <button type="button" onClick={onClose} disabled={isSubmitting} className="btn btn-secondary">
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={isSubmitting}
              style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}
            >
              {isSubmitting ? (
                <>
                  <span
                    style={{
                      width: '14px',
                      height: '14px',
                      border: '2px solid rgba(255,255,255,0.4)',
                      borderTop: '2px solid #fff',
                      borderRadius: '50%',
                      animation: 'spin 0.8s linear infinite',
                      display: 'inline-block',
                    }}
                  />
                  <span>Saving...</span>
                </>
              ) : (
                <span>Confirm & Save Expense</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
