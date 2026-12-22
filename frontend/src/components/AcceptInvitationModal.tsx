import { useEffect, useState } from 'react';
import { api, type InvitationInfo, type User } from '../api/client';

interface AcceptInvitationModalProps {
  token: string;
  currentUser: User | null;
  onClose: () => void;
  onSignIn: () => void;
  onVerifyEmail: () => void;
  onAccepted: (groupId: string) => void;
}

export function AcceptInvitationModal({
  token, currentUser, onClose, onSignIn, onVerifyEmail, onAccepted,
}: AcceptInvitationModalProps) {
  const [info, setInfo] = useState<InvitationInfo | null>(null);
  const [error, setError] = useState('');
  const [joining, setJoining] = useState(false);

  useEffect(() => {
    let active = true;
    api.getInvitationInfo(token)
      .then((invitation) => { if (active) setInfo(invitation); })
      .catch((error: unknown) => {
        if (active) setError(error instanceof Error ? error.message : 'Could not load the invitation.');
      });
    return () => { active = false; };
  }, [token]);

  const unavailable = info?.is_expired || ['expired', 'cancelled'].includes(info?.status ?? '');
  const join = async () => {
    setJoining(true);
    setError('');
    try {
      const accepted = await api.acceptInvitation(token);
      onAccepted(accepted.group_id);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not accept the invitation.');
    } finally {
      setJoining(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content" role="dialog" aria-modal="true" aria-label="Group invitation"
        onClick={(event) => event.stopPropagation()} style={{ padding: 32 }}>
        <h2>{info ? `Join ${info.group_name}` : 'Group invitation'}</h2>
        {!info && !error && <p role="status">Loading invitation details…</p>}
        {error && <p role="alert">{error}</p>}
        {unavailable && <p>This invitation is no longer available. Ask the group admin for a new link.</p>}
        {info && !unavailable && (
          <p>Use the verified email address that received the invitation.</p>
        )}
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 20 }}>
          <button className="btn btn-secondary" onClick={onClose} disabled={joining}>Close</button>
          {info && !unavailable && (!currentUser ? (
            <button className="btn btn-primary" onClick={onSignIn}>Sign in or create an account</button>
          ) : (
            <>
              <button className="btn btn-primary"
                onClick={currentUser.email_verified_at ? join : onVerifyEmail} disabled={joining}>
                {joining ? 'Joining…' : currentUser.email_verified_at ? 'Accept & Join' : 'Verify email'}
              </button>
              <button className="btn btn-secondary" onClick={onSignIn} disabled={joining}>Switch account</button>
            </>
          ))}
        </div>
      </div>
    </div>
  );
}
