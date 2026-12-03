# Third-party notices

NEXUS SOLSCAN original code and docs are MIT-licensed ([LICENSE](LICENSE)). Dependencies keep their own licences. Nothing third-party is vendored into this repository (`node_modules/` and `.venv/` are git-ignored).

## Production (runtime) npm dependencies

Inventory taken from `web/package-lock.json` on 2026-12-02 (98 production packages):

| Licence | Packages | Examples |
|---|---|---|
| MIT | 47 | next, react, react-dom, recharts, server-only |
| Apache-2.0 | 19 | `@img/sharp-*` platform wrappers (optional), others per lockfile |
| ISC | 13 | d3-array, d3-scale, d3-shape and related d3 modules (via recharts) |
| BSD-3-Clause / 0BSD / mixed permissive | 5 | d3-ease, source-map-js (BSD-3-Clause); tslib (0BSD); victory-vendor (MIT AND ISC AND BSD-3-Clause) |
| CC-BY-4.0 | 1 | caniuse-lite (browser-compatibility **data**; attribution licence) |
| LGPL-3.0-or-later (± Apache-2.0/MIT) | 14 platform variants | `@img/sharp-*` / `sharp-libvips-*`: optional Next.js image-optimisation binaries. NEXUS SOLSCAN does not use `next/image`. Only the host's matching variant is installed. The binaries are unmodified and dynamically linked, which is compatible with distributing this MIT application. |

All are compatible with distributing this project under MIT.

## Development-only tools
TypeScript, ESLint (+ eslint-config-next), Tailwind CSS, Vitest, Playwright and pytest (MIT/Apache-2.0). `@axe-core/playwright` and `axe-core` 4.14.1 (MPL-2.0) are used only in accessibility tests. They are used unmodified, so MPL's file-level copyleft creates no obligations for this MIT project. None of these tools are shipped to users.

## Data and trademarks
- Market and on-chain DEX data: **CoinGecko API / GeckoTerminal**, subject to the CoinGecko API Terms of Service. Attributed in the UI and reports. Not covered by this project's MIT licence.
- Solana on-chain data is read from public Solana RPC.
- "Solscan", "CoinGecko", "GeckoTerminal" and "Solana" are trademarks of their respective owners. This project is independent and not affiliated with them.
