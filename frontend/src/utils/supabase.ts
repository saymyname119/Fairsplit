import type { SupabaseClient } from '@supabase/supabase-js';

export const isSupabaseConfigured = (): boolean => {
  const url = import.meta.env.VITE_SUPABASE_URL;
  const key =
    import.meta.env.VITE_SUPABASE_ANON_KEY ||
    import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  return !!(
    url &&
    !url.includes('placeholder') &&
    !url.includes('your-project') &&
    key &&
    !key.includes('placeholder') &&
    !key.includes('your-anon-key')
  );
};

const supabaseUrl = isSupabaseConfigured()
  ? import.meta.env.VITE_SUPABASE_URL
  : 'https://placeholder.supabase.co';

const supabaseKey = isSupabaseConfigured()
  ? (import.meta.env.VITE_SUPABASE_ANON_KEY || import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY)
  : 'placeholder-anon-key';

const storageKey = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
localStorage.removeItem(storageKey);
localStorage.removeItem(`${storageKey}-code-verifier`);
localStorage.removeItem(`${storageKey}-user`);

const memory = new Map<string, string>();
const verifierKey = `${storageKey}-code-verifier`;
export const isGoogleCallback = new URLSearchParams(window.location.search).has('code');

// Ordinary cookie sessions and the offline demo do not need the OAuth SDK.
let client: SupabaseClient | undefined;
async function googleClient() {
  const { createClient } = await import('@supabase/supabase-js');
  return client ??= createClient(supabaseUrl, supabaseKey, {
    auth: {
      flowType: 'pkce',
      storageKey,
      autoRefreshToken: false,
      storage: {
        getItem: (key) => key === verifierKey ? sessionStorage.getItem(key) : memory.get(key) ?? null,
        setItem: (key, value) => {
          if (key === verifierKey) sessionStorage.setItem(key, value);
          else memory.set(key, value);
        },
        removeItem: (key) => {
          if (key === verifierKey) sessionStorage.removeItem(key);
          else memory.delete(key);
        },
      },
    },
  });
}

/**
 * Trigger Google OAuth sign-in via Supabase.
 * Redirects to Google's consent screen, then back to the app.
 */
export async function signInWithGoogle() {
  if (!isSupabaseConfigured()) {
    throw new Error(
      'Google sign-in is unavailable. Please sign in with your email.'
    );
  }
  const supabase = await googleClient();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: window.location.origin,
    },
  });
  if (error) throw error;
  return data;
}

export async function getGoogleAccessToken(): Promise<string | null> {
  if (!isGoogleCallback || !isSupabaseConfigured()) return null;
  const supabase = await googleClient();
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data.session?.access_token ?? null;
}

export function discardGoogleSession() {
  memory.clear();
}
