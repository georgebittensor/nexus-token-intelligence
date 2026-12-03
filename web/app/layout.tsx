import type { Metadata, Viewport } from "next";
import "./globals.css";
import { SiteFooter, SiteHeader } from "@/components/SiteChrome";

export const metadata: Metadata = {
  title: { default: "NEXUS Token Intelligence: See beyond market cap", template: "%s · NEXUS Token Intelligence" },
  description:
    "Independent, explainable fragility analytics for Solana tokens: exit liquidity, pool concentration, holder structure, and on-chain verification of reported reserves.",
  robots: { index: false, follow: false }, // pre-release
};

// Rendered per request: data mode (live vs synthetic fixtures) is a runtime setting, never baked in at build time.
export const dynamic = "force-dynamic";

export const viewport: Viewport = { themeColor: "#070b14", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const fixture = process.env.NEXUS_DATA_MODE === "fixture";
  return (
    <html lang="en">
      <body className="min-h-screen">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-3 focus:z-50 focus:rounded-md focus:bg-cyan focus:px-3 focus:py-2 focus:text-ink">
          Skip to content
        </a>
        <SiteHeader fixture={fixture} />
        <main id="main" className="mx-auto max-w-7xl px-4 sm:px-6">{children}</main>
        <SiteFooter />
      </body>
    </html>
  );
}
