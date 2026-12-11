import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { mapProductToCard } from "@/lib/products";
import { getClientIp, rateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import { sanitizeText } from "@/lib/validation";

export async function GET(request: Request) {
  const rl = rateLimit(`products-get:${getClientIp(request)}`, 120, 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Rate limit exceeded" },
      { status: 429, headers: rateLimitHeaders(rl) }
    );
  }

  const { searchParams } = new URL(request.url);
  const q = sanitizeText(searchParams.get("q") || "", 100);
  const ids = (searchParams.get("ids") || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 50);
  const rawLimit = Number(searchParams.get("limit") || "50");
  const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, Math.floor(rawLimit))) : 50;

  const now = new Date();
  const where: Record<string, unknown> = {
    deletedAt: null,
    status: { in: ["ACTIVE", "SOLD_OUT"] },
    OR: [{ publishAt: null }, { publishAt: { lte: now } }],
  };

  if (ids.length > 0) {
    where.id = { in: ids };
  }

  const rows = await prisma.product.findMany({
    where,
    include: { images: true },
    orderBy: [{ isNewArrival: "desc" }, { createdAt: "desc" }],
  });

  const filtered = q
    ? rows.filter((r) => {
        const hay = `${r.name} ${r.sku} ${r.fabric} ${r.colours} ${r.occasions} ${r.category}`.toLowerCase();
        return hay.includes(q.toLowerCase());
      })
    : rows;

  return NextResponse.json({
    products: filtered.slice(0, limit).map(mapProductToCard),
  });
}
