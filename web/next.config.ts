import type { NextConfig } from "next";

const dev = process.env.NODE_ENV !== "production";
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https://coin-images.coingecko.com https://assets.coingecko.com",
  "font-src 'self'",
  "connect-src 'self'",          // the browser only ever talks to this app; upstream APIs are server-side
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const nextConfig: NextConfig = {
  poweredByHeader: false,
  agentRules: false, // do not generate AI-agent instruction files (AGENTS.md)
  // Never trace local caches, ledgers, keys, env files or tests into the deployable server bundle.
  outputFileTracingExcludes: { "*": [".cache/**", "**/*.key", ".env*", "tests/**", "playwright-report/**", "test-results/**"] },
  reactStrictMode: true,
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "Content-Security-Policy", value: csp },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
      ],
    }];
  },
};

export default nextConfig;
