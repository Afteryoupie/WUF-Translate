import type { ThemeMode } from '../types.ts';

export const WUF_THEME_CACHE_KEY = 'wuf-ui-theme';

declare global {
  interface Window {
    __wufThemeReady?: Promise<void>;
    __wufThemeMode?: ThemeMode;
  }
}

export function resolveEffectiveTheme(mode: string | null | undefined): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark') {
    return mode;
  }
  try {
    const prefersDark = globalThis.matchMedia?.('(prefers-color-scheme: dark)')?.matches ?? false;
    return prefersDark ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function isKnownThemeMode(mode: unknown): mode is ThemeMode | 'auto' {
  return typeof mode === 'string' && ['system', 'auto', 'light', 'dark'].includes(mode);
}

export function applyThemeMode(mode: ThemeMode | 'auto'): 'light' | 'dark' {
  const selected = mode === 'auto' ? 'system' : mode;
  if (globalThis.window) window.__wufThemeMode = selected;
  const effective = resolveEffectiveTheme(selected);
  const root = globalThis.document?.documentElement;
  root?.setAttribute('data-theme', effective);
  root?.removeAttribute('data-theme-pending');
  try {
    globalThis.localStorage?.setItem(WUF_THEME_CACHE_KEY, selected);
  } catch {
    // Storage may be unavailable in privacy mode.
  }
  return effective;
}

export function bootstrapTheme(): Promise<void> {
  const page = globalThis.window;
  if (!page) return Promise.resolve();
  if (page.__wufThemeReady) return page.__wufThemeReady;
  const root = globalThis.document?.documentElement;
  let cached: string | null = null;
  try {
    cached = globalThis.localStorage?.getItem(WUF_THEME_CACHE_KEY) ?? null;
  } catch {
    // Fall back to the OS preference.
  }
  if (isKnownThemeMode(cached)) root?.removeAttribute('data-theme-pending');
  else root?.setAttribute('data-theme-pending', '');
  const render = () => root?.setAttribute('data-theme', resolveEffectiveTheme(page.__wufThemeMode ?? cached));
  render();
  try {
    globalThis.matchMedia?.('(prefers-color-scheme: dark)')?.addEventListener?.('change', render);
  } catch {
    // Media queries are optional.
  }

  page.__wufThemeReady = (async () => {
    try {
      const stored = await globalThis.chrome?.storage?.sync?.get?.(['wufSettings', 'theme']);
      const nested = (stored?.wufSettings as { theme?: unknown } | undefined)?.theme;
      const saved = isKnownThemeMode(nested) ? nested : stored?.theme;
      if (!page.__wufThemeMode && isKnownThemeMode(saved)) applyThemeMode(saved);
    } catch {
      // Keep the cached or system theme.
    } finally {
      root?.removeAttribute('data-theme-pending');
    }
  })();
  return page.__wufThemeReady;
}

bootstrapTheme();
