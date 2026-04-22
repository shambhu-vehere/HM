import { createContext, useContext, useEffect } from "react";

/**
 * ThemeContext — the application runs on a single, consistent dark theme so
 * every module looks and feels the same. The light-mode toggle that used to
 * live in the sidebar has been removed; this provider only exists now to
 * (a) attach the `.dark` class to <html> on mount (Tailwind's `dark:`
 * variants depend on it) and (b) keep the API surface of `useTheme()`
 * unchanged so existing callers don't need updating.
 */

const THEME = "dark";

const ThemeContext = createContext({ theme: THEME, setTheme: () => {} });

export function ThemeProvider({ children }) {
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add("dark");
    // `color-scheme: dark` teaches the browser to use dark scrollbars,
    // form controls, and the native date picker — matching our UI.
    root.style.colorScheme = "dark";
    // Legacy: older builds persisted a "light"/"dark" preference. Drop the
    // key so it doesn't drift from the single source of truth (always dark).
    try {
      localStorage.removeItem("link-status-theme");
    } catch (_) {
      /* ignore */
    }
  }, []);

  return (
    <ThemeContext.Provider value={{ theme: THEME, setTheme: () => {} }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error("useTheme must be used within ThemeProvider");
  return ctx;
}
