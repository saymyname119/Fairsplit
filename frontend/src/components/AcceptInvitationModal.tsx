import { useEffect, useState } from 'react';
import { ArrowRight, Loader2, X } from 'lucide-react';
import { api, type InvitationInfo, type User } from '../api/client';

interface AcceptInvitationModalProps {
  token: string;
  currentUser: User | null;
  isSigningIn: boolean;
  onOpenAuth: (email: string) => void;
  onClose: () => void;
  onAccepted: (groupId: string) => Promise<void>;
}

export function AcceptInvitationModal({
  token,
  currentUser,
  isSigningIn,
  onOpenAuth,
  onClose,
  onAccepted,
}: AcceptInvitationModalProps) {
  const [info, setInfo] = useState<InvitationInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    api.getInvitationInfo(token, controller.signal).then(
      (invitation) => {
        if (controller.signal.aborted) return;
        setInfo(invitation);
        setLoading(false);
      },
      (err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Could not load the invitation.');
        setLoading(false);
      },
    );
    return () => controller.abort();
  }, [token, attempt]);

  const matchingAccount = !!info && currentUser?.email.toLowerCase() === info.email.toLowerCase();
  const alreadyAccepted = info?.status === 'accepted';
  const unavailable = info && !alreadyAccepted && (info.is_expired || info.status !== 'pending');
  const busy = submitting || isSigningIn;

  async function handleAccept() {
    setSubmitting(true);
    setError('');
    try {
      const result = await api.acceptInvitation(token);
      await onAccepted(result.group_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open the group. Try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="modal-overlay">
      <div
        className="modal-content"
        role="dialog"
        aria-modal="true"
        aria-labelledby="invitation-title"
        style={{ padding: '24px', maxWidth: '440px' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', gap: 12 }}>
          <h2 id="invitation-title" style={{ fontFamily: 'var(--font-display)', fontSize: '26px', overflowWrap: 'anywhere' }}>
            {info ? `Join ${info.group_name}` : 'Group invitation'}
          </h2>
          <button type="button" onClick={onClose} disabled={submitting} className="btn-icon-circular" aria-label="Close invitation">
            <X size={18} />
          </button>
        </div>

        {loading && <p role="status" style={{ marginTop: 16 }}>Loading invitation…</p>}
        {error && <p role="alert" style={{ marginTop: 16, color: 'var(--color-error)' }}>{error}</p>}
        {!info && !loading && (
          <button type="button" className="btn btn-secondary" style={{ marginTop: 16 }} onClick={() => {
            setError('');
            setLoading(true);
            setAttempt((previous) => previous + 1);
          }}>Try again</button>
        )}
        {info && (
          <>
            <p style={{ marginTop: 16, overflowWrap: 'anywhere' }}>
              <strong>{info.invited_by_name}</strong> invited <strong>{info.email}</strong> to split expenses on FairSplit.
            </p>
            {unavailable ? (
              <p role="status" style={{ marginTop: 16 }}>
                {info.is_expired ? 'This invitation has expired.' : 'This invitation is no longer available.'}
                {' '}Ask the group admin for a fresh link.
              </p>
            ) : (
              <div style={{ marginTop: 16 }}>
                {!currentUser && <p>Sign in or create an account with the invited email address.</p>}
                {currentUser && !matchingAccount && (
                  <p style={{ overflowWrap: 'anywhere' }}>You’re signed in as {currentUser.email}. Switch to the invited account to continue.</p>
                )}
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ marginTop: 16 }}
                  disabled={busy}
                  onClick={matchingAccount ? handleAccept : () => onOpenAuth(info.email)}
                >
                  {busy && <Loader2 className="animate-spin" size={16} />}
                  {submitting ? 'Opening group…' : isSigningIn ? 'Signing in…' : matchingAccount
                    ? (alreadyAccepted ? 'Open group' : 'Accept invitation')
                    : (currentUser ? 'Switch account' : 'Sign in or create account')}
                  {!busy && <ArrowRight size={16} />}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
