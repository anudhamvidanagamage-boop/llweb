import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { logAudit, requireAdmin, verifySameOrigin } from "@/lib/auth";
import { PRODUCT_CATEGORIES } from "@/lib/constants";
import { getClientIp, rateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import { isSafeUploadUrl, sanitizeText } from "@/lib/validation";

const VALID_CATEGORIES = new Set<string>(PRODUCT_CATEGORIES.map((c) => c.value));
const VALID_BADGES = new Set(["HANDLOOM", "IMPORTED"]);
const VALID_STATUSES = new Set(["ACTIVE", "DRAFT", "HIDDEN", "SOLD_OUT"]);

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireAdmin();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await params;
  const product = await prisma.product.findUnique({
    where: { id },
    include: { images: { orderBy: { sortOrder: "asc" } } },
  });
  if (!product) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ product });
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }
  const rl = rateLimit(`admin-prod-put:${getClientIp(request)}`, 60, 15 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests" },
      { status: 429, headers: rateLimitHeaders(rl) }
    );
  }

  let session;
  try {
    session = await requireAdmin();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  try {
    const existing = await prisma.product.findUnique({ where: { id } });
    if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const body = await request.json();
    const category = sanitizeText(body.category || existing.category, 32);
    const badge = sanitizeText(body.badge || existing.badge, 16);
    const status = sanitizeText(body.status || existing.status, 16);

    if (!VALID_CATEGORIES.has(category) || !VALID_BADGES.has(badge) || !VALID_STATUSES.has(status)) {
      return NextResponse.json({ error: "Invalid category, badge, or status" }, { status: 400 });
    }

    const rawImages = Array.isArray(body.images) ? body.images.slice(0, 12) : [];
    const safeImages = rawImages.filter(
      (img: { url?: unknown }) => typeof img?.url === "string" && isSafeUploadUrl(img.url)
    );

    const updated = await prisma.$transaction(async (tx) => {
      await tx.productImage.deleteMany({ where: { productId: id } });
      return tx.product.update({
        where: { id },
        data: {
          sku: sanitizeText(body.sku || existing.sku, 40),
          slug: sanitizeText(body.slug || existing.slug, 140),
          name: sanitizeText(body.name || existing.name, 160),
          category,
          badge,
          fabric: sanitizeText(body.fabric ?? existing.fabric, 120),
          weave: sanitizeText(body.weave ?? existing.weave, 120),
          origin: sanitizeText(body.origin ?? existing.origin, 80),
          length: sanitizeText(body.length ?? existing.length, 120),
          colours: JSON.stringify(
            Array.isArray(body.colours) ? body.colours.slice(0, 15).map((c: unknown) => sanitizeText(c, 40)) : []
          ),
          occasions: JSON.stringify(
            Array.isArray(body.occasions) ? body.occasions.slice(0, 10).map((o: unknown) => sanitizeText(o, 40)) : []
          ),
          shortDesc: sanitizeText(body.shortDesc ?? existing.shortDesc, 600),
          longDesc: sanitizeText(body.longDesc ?? existing.longDesc, 3000),
          care: sanitizeText(body.care ?? existing.care, 500),
          priceLkr: Math.max(0, Math.round(Number(body.priceLkr) || 0)),
          compareAtLkr: body.compareAtLkr ? Math.max(0, Math.round(Number(body.compareAtLkr))) : null,
          costLkr: Math.max(0, Math.round(Number(body.costLkr) || 0)),
          stock: Math.max(0, Math.round(Number(body.stock) || 0)),
          lowStockThreshold: Math.max(0, Math.round(Number(body.lowStockThreshold) || 3)),
          status,
          isPreOrder: Boolean(body.isPreOrder),
          isNewArrival: Boolean(body.isNewArrival),
          publishAt: body.publishAt ? new Date(body.publishAt) : null,
          seoTitle: body.seoTitle ? sanitizeText(body.seoTitle, 160) : null,
          seoDesc: body.seoDesc ? sanitizeText(body.seoDesc, 320) : null,
          images: {
            create: safeImages.map(
              (img: { url: string; altText?: string; isCover?: boolean }, idx: number) => ({
                url: img.url,
                altText: sanitizeText(img.altText || body.name || existing.name, 160),
                sortOrder: idx,
                isCover: Boolean(img.isCover ?? idx === 0),
              })
            ),
          },
        },
        include: { images: { orderBy: { sortOrder: "asc" } } },
      });
    });

    await logAudit({
      userId: session.userId,
      action: "PRODUCT_UPDATE",
      entityType: "Product",
      entityId: id,
      details: {
        priceChanged: existing.priceLkr !== updated.priceLkr ? [existing.priceLkr, updated.priceLkr] : undefined,
        stockChanged: existing.stock !== updated.stock ? [existing.stock, updated.stock] : undefined,
      },
    });

    return NextResponse.json({ product: updated });
  } catch {
    return NextResponse.json({ error: "Update failed" }, { status: 400 });
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }
  let session;
  try {
    session = await requireAdmin();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;
  await prisma.product.update({
    where: { id },
    data: { deletedAt: new Date() },
  });

  await logAudit({
    userId: session.userId,
    action: "PRODUCT_SOFT_DELETE",
    entityType: "Product",
    entityId: id,
  });

  return NextResponse.json({ ok: true });
}
