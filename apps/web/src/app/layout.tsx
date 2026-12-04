import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/app-shell";
import { PANEL_SCRIPT } from "@/lib/panels";
import { THEME_SCRIPT } from "@/lib/theme-script";
import { inter, jetbrainsMono } from "./fonts";
import "./theme.css";

export const metadata: Metadata = {
  title: "Software Factory",
};

export const viewport: Viewport = {
  // The browser chrome's colour is a <meta> tag, which can't read CSS variables, so these copy `--background` from
  // theme.css (dark, then light). Change them together.
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: "#0a0a0b" },
    { media: "(prefers-color-scheme: light)", color: "#fafafb" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // The theme script sets data-theme, and the panel script the panels' saved widths and collapsed states, before React hydrates.
    <html lang="en" className={`${inter.variable} ${jetbrainsMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: PANEL_SCRIPT }} />
      </head>
      <body>
        <AppShell>{children}</AppShell>
      </body>
    </html>
  );
}
