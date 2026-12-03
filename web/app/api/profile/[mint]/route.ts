import { NextResponse } from "next/server";
import { guardedProfile } from "@/lib/server/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request, { params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  const v = await guardedProfile(req, mint);
  if (v instanceof NextResponse) return v;
  return NextResponse.json({ profile: v.profile, meta: v.meta }, { headers: { "cache-control": "private, max-age=60" } });
}
