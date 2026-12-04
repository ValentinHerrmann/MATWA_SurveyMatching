/**
 * Light/dark theme. Without a stored choice the theme follows the OS setting (also live);
 * a click on the header toggle stores an explicit choice. app.html applies it before first paint.
 */
export const theme = $state<{ dark: boolean }>({ dark: false });

function stored(): 'light' | 'dark' | null {
  try {
    const v = localStorage.getItem('theme');
    return v === 'light' || v === 'dark' ? v : null;
  } catch {
    return null;
  }
}

function apply(dark: boolean): void {
  theme.dark = dark;
  document.documentElement.classList.toggle('dark', dark);
}

export function initTheme(): void {
  const mq = matchMedia('(prefers-color-scheme: dark)');
  const s = stored();
  apply(s ? s === 'dark' : mq.matches);
  mq.addEventListener('change', (e) => {
    if (!stored()) apply(e.matches);
  });
}

export function toggleTheme(): void {
  apply(!theme.dark);
  try {
    localStorage.setItem('theme', theme.dark ? 'dark' : 'light');
  } catch {
    /* ignore */
  }
}
