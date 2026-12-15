import { useEffect, useState, useSyncExternalStore } from 'react';

const STORAGE_KEY = 'fairsplit_theme';
const SYSTEM_THEME_QUERY = '(prefers-color-scheme: dark)';

function subscribeToSystemTheme(onChange: () => void) {
  const media = window.matchMedia(SYSTEM_THEME_QUERY);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

function systemPrefersDark() {
  return window.matchMedia(SYSTEM_THEME_QUERY).matches;
}

export function useDarkMode(): [boolean, () => void] {
  const [preference, setPreference] = useState<'light' | 'dark' | null>(() => {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored === 'light' || stored === 'dark' ? stored : null;
  });
  const systemIsDark = useSyncExternalStore(subscribeToSystemTheme, systemPrefersDark);
  const isDark = preference === null ? systemIsDark : preference === 'dark';

  useEffect(() => {
    const html = document.documentElement;
    if (isDark) {
      html.setAttribute('data-theme', 'dark');
    } else {
      html.removeAttribute('data-theme');
    }
  }, [isDark]);

  useEffect(() => {
    if (preference !== null) localStorage.setItem(STORAGE_KEY, preference);
  }, [preference]);

  const toggle = () => setPreference(isDark ? 'light' : 'dark');

  return [isDark, toggle];
}
