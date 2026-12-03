import "server-only";
import { NextResponse } from "next/server";
import { isSolanaAddress } from "@/lib/core/base58";
import { getProfileView, type ProfileView } from "./profileService";
import { allow, clientIdFrom } from "./rateLimit";
import { redactDiagnostic } from "./credentials";

/** Shared guard for API routes: validation -> rate limit -> profile. Errors are generic and sanitised. */
export async function guardedProfile(req: Request, mint: string): Promise<ProfileView | NextResponse> {
  if (!isSolanaAddress(mint)) return NextResponse.json({ error: "invalid Solana address" }, { status: 400 });
  if (!allow(clientIdFrom(req.headers))) return NextResponse.json({ error: "rate limited" }, { status: 429, headers: { "retry-after": "60" } });
  try {
    const view = await getProfileView(mint);
    if (view.meta.upstreamDown && !view.meta.stale) return NextResponse.json({ error: "data provider unavailable" }, { status: 503 });
    return view;
  } catch (e) {
    if ((e as Error)?.message === "unknown fixture mint") return NextResponse.json({ error: "not available in fixture mode" }, { status: 404 });
    console.error("profile error:", redactDiagnostic(String((e as Error)?.message ?? e)));
    return NextResponse.json({ error: "internal error" }, { status: 500 });
  }
}
