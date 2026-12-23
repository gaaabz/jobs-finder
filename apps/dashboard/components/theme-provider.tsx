'use client';

import { ThemeProvider as NextThemesProvider } from 'next-themes';
import type { ReactNode } from 'react';

/**
 * Theme state, persisted and system-aware.
 *
 * `defaultTheme="system"` is what makes the first visit follow prefers-color-scheme; the
 * moment the user picks one, next-themes writes it to localStorage and stops following.
 * The inline script it injects sets the class before first paint, so neither theme flashes
 * the other on load.
 */
export function ThemeProvider({ children }: { children: ReactNode }) {
  return (
    <NextThemesProvider attribute="class" defaultTheme="system" enableSystem>
      {children}
    </NextThemesProvider>
  );
}
