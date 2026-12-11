import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { logAudit, requireAdmin, verifySameOrigin } from "@/lib/auth";
import { PRODUCT_CATEGORIES, slugify } from "@/lib/constants";
import { getClientIp, rateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import { isSafeUploadUrl, sanitizeText } from "@/lib/validation";

const VALID_CATEGORIES = new Set<string>(PRODUCT_CATEGORIES.map((c) => c.value));
const VALID_BADGES = new Set(["HANDLOOM", "IMPORTED"]);
const VALID_STATUSES = new Set(["ACTIVE", "DRAFT", "HIDDEN", "SOLD_OUT"]);

export async function GET(request: Request) {
  const rl = rateLimit(`admin-products-get:${getClientIp(request)}`, 60, 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Rate limit exceeded" },
      { status: 429, headers: rateLimitHeaders(rl) }
    );
  }

  try {
    await requireAdmin();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const includeDeleted = searchParams.get("includeDeleted") === "1";

  const products = await prisma.product.findMany({
    where: includeDeleted ? {} : { deletedAt: null },
    include: { images: { orderBy: { sortOrder: "asc" } } },
    orderBy: { createdAt: "desc" },
  });

  return NextResponse.json({ products });
}

export async function POST(request: Request) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }
  const rl = rateLimit(`admin-products-mut:${getClientIp(request)}`, 40, 15 * 60 * 1000);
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

  try {
    const body = await request.json();
    const name = sanitizeText(body.name, 160);
    if (!name) {
      return NextResponse.json({ error: "Product name is required" }, { status: 400 });
    }

    const category = sanitizeText(body.category || "RAYON_HANDLOOM", 32);
    const badge = sanitizeText(body.badge || "HANDLOOM", 16);
    const status = sanitizeText(body.status || "ACTIVE", 16);

    if (!VALID_CATEGORIES.has(category)) {
      return NextResponse.json({ error: "Invalid category" }, { status: 400 });
    }
    if (!VALID_BADGES.has(badge)) {
      return NextResponse.json({ error: "Invalid badge" }, { status: 400 });
    }
    if (!VALID_STATUSES.has(status)) {
      return NextResponse.json({ error: "Invalid status" }, { status: 400 });
    }

    const sku =
      sanitizeText(body.sku, 40) ||
      `LL-${Date.now().toString().slice(-5)}-${Math.floor(10 + Math.random() * 90)}`;
    const baseSlug = slugify(sanitizeText(body.slug || name, 120)) || `saree-${Date.now()}`;
    const existingSlug = await prisma.product.findUnique({ where: { slug: baseSlug } });
    const slug = existingSlug ? `${baseSlug}-${Date.now().toString().slice(-4)}` : baseSlug;

    const rawImages = Array.isArray(body.images) ? body.images.slice(0, 12) : [];
    const safeImages = rawImages.filter(
      (img: { url?: unknown }) => typeof img?.url === "string" && isSafeUploadUrl(img.url)
    );

    const created = await prisma.product.create({
      data: {
        sku,
        slug,
        name,
        category,
        badge,
        fabric: sanitizeText(body.fabric, 120),
        weave: sanitizeText(body.weave, 120),
        origin: sanitizeText(body.origin || "Sri Lanka", 80),
        length: sanitizeText(body.length || "Approx. 5.5 m body + blouse piece", 120),
        colours: JSON.stringify(
          Array.isArray(body.colours) ? body.colours.slice(0, 15).map((c: unknown) => sanitizeText(c, 40)) : []
        ),
        occasions: JSON.stringify(
          Array.isArray(body.occasions) ? body.occasions.slice(0, 10).map((o: unknown) => sanitizeText(o, 40)) : []
        ),
        shortDesc: sanitizeText(body.shortDesc, 600),
        longDesc: sanitizeText(body.longDesc, 3000),
        care: sanitizeText(body.care, 500),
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
              altText: sanitizeText(img.altText || name, 160),
              sortOrder: idx,
              isCover: Boolean(img.isCover ?? idx === 0),
            })
          ),
        },
      },
      include: { images: true },
    });

    await logAudit({
      userId: session.userId,
      action: "PRODUCT_CREATE",
      entityType: "Product",
      entityId: created.id,
      details: { sku: created.sku, priceLkr: created.priceLkr, stock: created.stock },
    });

    return NextResponse.json({ product: created }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Could not create product" }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }
  const rl = rateLimit(`admin-products-bulk:${getClientIp(request)}`, 30, 15 * 60 * 1000);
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

  try {
    const { ids, action, value } = (await request.json()) as {
      ids: string[];
      action: "hide" | "activate" | "markNew" | "category" | "pricePercent" | "restore";
      value?: string | number;
    };

    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 100) {
      return NextResponse.json({ error: "Select 1 to 100 products." }, { status: 400 });
    }
    const cleanIds = ids.map((id) => sanitizeText(id, 64)).filter(Boolean);

    if (action === "hide") {
      await prisma.product.updateMany({ where: { id: { in: cleanIds } }, data: { status: "HIDDEN" } });
    } else if (action === "activate") {
      await prisma.product.updateMany({ where: { id: { in: cleanIds } }, data: { status: "ACTIVE" } });
    } else if (action === "markNew") {
      await prisma.product.updateMany({ where: { id: { in: cleanIds } }, data: { isNewArrival: true } });
    } else if (action === "category" && typeof value === "string" && VALID_CATEGORIES.has(value)) {
      await prisma.product.updateMany({
        where: { id: { in: cleanIds } },
        data: {
          category: value,
          badge: value === "IMPORTED" ? "IMPORTED" : "HANDLOOM",
        },
      });
    } else if (action === "restore") {
      await prisma.product.updateMany({ where: { id: { in: cleanIds } }, data: { deletedAt: null } });
    } else if (action === "pricePercent") {
      const pct = Math.max(-50, Math.min(200, Number(value) || 0));
      const rows = await prisma.product.findMany({ where: { id: { in: cleanIds } } });
      for (const r of rows) {
        const nextPrice = Math.max(100, Math.round((r.priceLkr * (1 + pct / 100)) / 50) * 50);
        await prisma.product.update({ where: { id: r.id }, data: { priceLkr: nextPrice } });
      }
    } else {
      return NextResponse.json({ error: "Unsupported bulk action" }, { status: 400 });
    }

    await logAudit({
      userId: session.userId,
      action: `PRODUCT_BULK_${action.toUpperCase()}`,
      entityType: "Product",
      details: { ids: cleanIds, value },
    });

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Bulk update failed" }, { status: 500 });
  }
}
