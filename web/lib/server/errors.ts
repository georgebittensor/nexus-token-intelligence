import "server-only";
import { causeOf, type FailureCause } from "@/lib/core/components";

export type UpstreamKind = "coingecko" | "solana-rpc";
export type UpstreamStatus = number | "network" | "timeout" | "budget" | "no-key" | "rate-limited" | "config";

/** Sanitised upstream error: never contains URLs with credentials, headers, or stack traces for clients. */
export class UpstreamError extends Error {
  /** Seconds until the upstream may be called again, when a Retry-After or an active cooldown says so (S3). */
  retryAfterS?: number;
  constructor(
    readonly source: UpstreamKind,
    readonly status: UpstreamStatus,
    readonly endpoint: string,
    message: string,
  ) {
    super(message);
    this.name = "UpstreamError";
  }
  /** S2 classification of this failure (named failureCause: Error already has an unrelated `cause` property). */
  get failureCause(): FailureCause { return causeOf(this.status); }
  /** Worth retrying soon: rate limits and transient failures (408, 5xx, timeouts, network). Not: other 4xx, budget, auth/config. */
  get retryable() { const c = this.failureCause; return c === "rate-limited" || c === "transient"; }
  toPublic() { return { source: this.source, status: this.status, endpoint: this.endpoint, message: this.message }; }
}
