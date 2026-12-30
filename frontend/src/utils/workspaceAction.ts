export type WorkspaceAction = 'group' | 'expense';
const key = 'fairsplit:after-google';

// Only remember which dialog to open. No draft, account, or session data.
export function rememberAction(action: WorkspaceAction | null) {
  if (action) sessionStorage.setItem(key, action);
  else sessionStorage.removeItem(key);
}

export function resumeAction(googleCallback: boolean) {
  const value = sessionStorage.getItem(key);
  sessionStorage.removeItem(key);
  return googleCallback && (value === 'group' || value === 'expense') ? value : null;
}

export function nextDialog(action: WorkspaceAction | null, signingIn: boolean, signedIn: boolean,
  memberCount: number | null) {
  if (!action || signingIn) return null;
  if (!signedIn) return 'auth';
  // A null count means groups are still loading or a retry is needed.
  if (memberCount === null) return null;
  if (action === 'group' || memberCount === 0) return 'group';
  return memberCount === 1 ? 'members' : 'expense';
}
