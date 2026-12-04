import localFont from "next/font/local";

// Inter and JetBrains Mono (SIL Open Font License, see fonts/*-OFL.txt),
// variable weights, Latin subset, served from the factory itself: the UI makes
// no request to Google or any other font host. theme.css names them as
// --font-sans and --font-mono.

export const inter = localFont({
  src: "./fonts/inter-latin-wght.woff2",
  weight: "100 900",
  variable: "--font-inter",
  display: "swap",
});

export const jetbrainsMono = localFont({
  src: "./fonts/jetbrains-mono-latin-wght.woff2",
  weight: "100 800",
  variable: "--font-jetbrains-mono",
  display: "swap",
});
