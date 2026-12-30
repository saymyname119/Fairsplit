import { useEffect, useState } from 'react';
import type { Group, SettlementTransaction } from '../api/client';
import type { Workspace } from '../api/demo';
import { formatMoney } from '../utils/currency';

type Payment = Awaited<ReturnType<Workspace['getSettlementHistory']>>[number];
export function SettlementHistory({ api, group, revision, onRefresh, canManagePayment }: {
  api: Workspace;
  group: Group; revision: SettlementTransaction[]; onRefresh: () => void;
  canManagePayment: (payerId: string, payeeId: string) => boolean;
}) {
  const [payments, setPayments] = useState<Payment[] | null>(null);
  const [error, setError] = useState('');
  const [notices, setNotices] = useState<Awaited<ReturnType<Workspace['getNotifications']>>>([]);
  const [noticeError, setNoticeError] = useState('');
  const [pending, setPending] = useState<{ payment: Payment; version: number; key: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    api.getSettlementHistory(group.id).then(data => { if (active) { setPayments(data); setError(''); } })
      .catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [api, group.id, revision]);
  useEffect(() => {
    let active = true;
    const load = () => api.getNotifications(group.id).then(data => {
      if (active) { setNotices(data); setNoticeError(''); }
    }).catch(() => { if (active) setNoticeError('Updates are temporarily unavailable.'); });
    void load();
    const timer = window.setInterval(load, 10000);
    return () => { active = false; window.clearInterval(timer); };
  }, [api, group.id, revision]);
  const name = (id: string) => group.members.find(m => m.user_id === id)?.user?.name || 'Former member';
  return <section className="card-cream" style={{ padding: 24, gridColumn: '1 / -1' }}>
    <h3>Payment history</h3>
    {error && <p role="alert">{error}</p>}
    {!payments && !error && <p role="status">Loading payment history…</p>}
    {payments?.length === 0 && !error && <p>No payments recorded yet.</p>}
    {payments?.map(p => <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 0' }}>
      <span>{name(p.from_user_id)} → {name(p.to_user_id)} · {formatMoney(Number(p.amount), group.currency)}
        {p.reversal_of ? ' · reversal' : payments.some(r => r.reversal_of === p.id) ? ' · reversed' : ''}
        {p.recorded_by_id && <small> · Recorded by {name(p.recorded_by_id)}</small>}</span>
      {canManagePayment(p.from_user_id, p.to_user_id) && !p.reversal_of
        && !payments.some(r => r.reversal_of === p.id) && <button className="btn btn-secondary" disabled={busy}
        onClick={async () => {
          setBusy(true); setError('');
          try { setPending({ payment: p, version: await api.getBalanceVersion(group.id), key: crypto.randomUUID() }); }
          catch (err) { setError(err instanceof Error ? err.message : 'Could not load balances'); }
          finally { setBusy(false); }
        }}>Reverse</button>}
    </div>)}
    <h4>Recent updates</h4>
    {noticeError && <p role="status">{noticeError}</p>}
    {!notices.length && !noticeError && <p>No updates yet.</p>}
    {notices.slice(0, 5).map(n => <p key={n.id}><strong>{n.title}</strong> · {n.body}</p>)}
    {pending && <div role="dialog" aria-label="Reverse payment">
      <p>Reverse this payment of {formatMoney(Number(pending.payment.amount), group.currency)}? This restores the debt and keeps the original record.</p>
      <button className="btn btn-secondary" disabled={busy} onClick={() => setPending(null)}>Cancel</button>
      <button className="btn btn-primary" disabled={busy} onClick={async () => {
        setBusy(true); setError('');
        try {
          await api.reverseSettlement(group.id, pending.payment.id, pending.version, pending.key);
          setPending(null); onRefresh();
        } catch (err) { setError(err instanceof Error ? err.message : 'Reversal failed'); }
        finally { setBusy(false); }
      }}>Confirm reversal</button>
    </div>}
  </section>;
}
