import "server-only";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * Hard request budget. Every upstream ATTEMPT (incl. failures and retries) is counted.
 * With NEXUS_CG_LEDGER set (local dev), attempts are appended to a JSONL ledger shared with the
 * Python prototype so the phase total survives restarts. Without it (deployment), an in-memory
 * per-day counter enforces NEXUS_CG_DAILY_LIMIT.
 */
export class BudgetExceededError extends Error {}

class Budget {
  private used = 0;
  private day = new Date().toISOString().slice(0, 10);
  private dayUsed = 0;
  private loaded = false;

  private get ledger() { return process.env.NEXUS_CG_LEDGER || null; }
  private get limit() { return Number(process.env.NEXUS_CG_BUDGET || 3000); }
  private get dailyLimit() { return Number(process.env.NEXUS_CG_DAILY_LIMIT || 10000); }

  private load() {
    if (this.loaded) return;
    this.loaded = true;
    if (this.ledger && existsSync(/*turbopackIgnore: true*/ this.ledger)) this.used = readFileSync(/*turbopackIgnore: true*/ this.ledger, "utf8").split("\n").filter(Boolean).length;
  }

  check() {
    this.load();
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.day) { this.day = today; this.dayUsed = 0; }
    if (this.used >= this.limit) throw new BudgetExceededError(`CoinGecko request budget exhausted (${this.used}/${this.limit})`);
    if (this.dayUsed >= this.dailyLimit) throw new BudgetExceededError("CoinGecko daily request ceiling reached");
  }

  record(endpoint: string, status: number | string, attempt: number) {
    this.load();
    this.used += 1;
    this.dayUsed += 1;
    if (this.ledger) {
      mkdirSync(/*turbopackIgnore: true*/ path.dirname(this.ledger), { recursive: true });
      appendFileSync(/*turbopackIgnore: true*/ this.ledger, JSON.stringify({ n: this.used, ts: new Date().toISOString(), endpoint, status, attempt, client: "web" }) + "\n");
    }
  }

  summary() { this.load(); return { used: this.used, limit: this.limit, dayUsed: this.dayUsed, dailyLimit: this.dailyLimit }; }
}

export const budget = new Budget();
