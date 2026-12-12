import { useEffect, useRef, useState } from 'react';

type Theme = 'light' | 'dark' | 'system';
const storageKey = 'sheba-care-appearance';
const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
const choices: Theme[] = ['light', 'dark', 'system'];
const labels: Record<Theme, string> = { light: 'Light', dark: 'Dark', system: 'System' };

function readTheme(): Theme {
  try {
    const saved = window.localStorage.getItem(storageKey);
    if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
  } catch {
    // The theme still works when browser storage is unavailable.
  }
  return 'system';
}

function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme === 'system' ? systemTheme.matches ? 'dark' : 'light' : theme;
}

// Set the appearance before React renders so navigation keeps the selected theme.
applyTheme(readTheme());

function ThemeIcon({ theme }: { theme: Theme }) {
  return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {theme === 'light' ? <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4" />
    </> : theme === 'dark' ? <path d="M20.7 14.2A8.7 8.7 0 0 1 9.8 3.3a8.8 8.8 0 1 0 10.9 10.9Z" /> : <>
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M12 17v4m-4 0h8" />
    </>}
  </svg>;
}

export function ThemeSwitch() {
  const [theme, setTheme] = useState<Theme>(readTheme);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    applyTheme(theme);
    const onSystemChange = () => { if (theme === 'system') applyTheme(theme); };
    const onStorage = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null) setTheme(readTheme());
    };
    systemTheme.addEventListener('change', onSystemChange);
    window.addEventListener('storage', onStorage);
    return () => {
      systemTheme.removeEventListener('change', onSystemChange);
      window.removeEventListener('storage', onStorage);
    };
  }, [theme]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); trigger.current?.focus(); }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  function choose(value: Theme) {
    setTheme(value);
    applyTheme(value);
    try { window.localStorage.setItem(storageKey, value); } catch { /* Session preference remains available. */ }
    setOpen(false);
    trigger.current?.focus();
  }

  return <div className="theme-switch" ref={root}>
    <button className="theme-trigger" ref={trigger} type="button" aria-label={`Appearance: ${labels[theme]}`}
      title={`Appearance: ${labels[theme]}`} aria-expanded={open} onClick={() => setOpen(value => !value)}>
      <ThemeIcon theme={theme} />
    </button>
    {open && <div className="theme-options" role="group" aria-label="Color theme">
      {choices.map(value => <button key={value} type="button" aria-pressed={theme === value} onClick={() => choose(value)}>
        <ThemeIcon theme={value} /><span>{labels[value]}</span>{theme === value && <span className="theme-check" aria-hidden="true">✓</span>}
      </button>)}
    </div>}
  </div>;
}
