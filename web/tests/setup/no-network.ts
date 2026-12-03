/** Block real network access in unit/integration tests: they must use injected fakes. */
const blocked = (...args: unknown[]) => {
  throw new Error(`Network access is disabled in tests (attempted fetch: ${String(args[0]).slice(0, 80)})`);
};
globalThis.fetch = blocked as typeof fetch;
