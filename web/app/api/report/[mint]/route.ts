import { NextResponse } from "next/server";
import { profileMarkdown } from "@/lib/core/report";
import { guardedProfile } from "@/lib/server/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: Request, { params }: { params: Promise<{ mint: string }> }) {
  const { mint } = await params;
  const format = new URL(req.url).searchParams.get("format") ?? "json";
  if (format !== "json" && format !== "md") return NextResponse.json({ error: "format must be json or md" }, { status: 400 });
  const v = await guardedProfile(req, mint);
  if (v instanceof NextResponse) return v;
  const stamp = (v.profile.as_of ?? "snapshot").replace(/[^0-9A-Za-z]/g, "").slice(0, 15);
  const name = `nexus-token-intelligence_${v.profile.token.symbol ?? "token"}_${stamp}`.replace(/[^\w.-]/g, "");
  if (format === "md")
    return new NextResponse(profileMarkdown(v.profile, { edition: v.meta.edition }), {
      headers: { "content-type": "text/markdown; charset=utf-8", "content-disposition": `attachment; filename="${name}.md"` },
    });
  return new NextResponse(JSON.stringify({ profile: v.profile, meta: v.meta }, null, 1), {
    headers: { "content-type": "application/json; charset=utf-8", "content-disposition": `attachment; filename="${name}.json"` },
  });
}
