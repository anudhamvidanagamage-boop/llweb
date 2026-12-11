import { NextResponse } from "next/server";
import { logAudit, requireAdmin, verifySameOrigin } from "@/lib/auth";
import { DEFAULT_SETTINGS, StoreSettings, updateStoreSetting } from "@/lib/settings";
import { getClientIp, rateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import { isSafeHref, isValidEmail, sanitizeText } from "@/lib/validation";

const ALLOWED_KEYS = new Set(Object.keys(DEFAULT_SETTINGS));

export async function PUT(request: Request) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }

  const rl = rateLimit(`admin-settings:${getClientIp(request)}`, 30, 15 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests" },
      { status: 429, headers: rateLimitHeaders(rl) }
    );
  }

  let session;
  try {
    session = await requireAdmin("OWNER");
  } catch (err) {
    const code = err instanceof Error && err.message === "FORBIDDEN" ? 403 : 401;
    return NextResponse.json({ error: "Owner access required" }, { status: code });
  }

  try {
    const updates = (await request.json()) as Record<string, unknown>;
    const appliedKeys: string[] = [];

    for (const [key, val] of Object.entries(updates)) {
      if (!ALLOWED_KEYS.has(key)) {
        return NextResponse.json({ error: `Unsupported setting key: ${key}` }, { status: 400 });
      }
      if (key === "email" && typeof val === "string" && !isValidEmail(val.trim())) {
        return NextResponse.json({ error: "Invalid store email address." }, { status: 400 });
      }
      if (
        (key === "homepageBanner" || key === "seasonalBanner") &&
        val &&
        typeof val === "object" &&
        "ctaHref" in val
      ) {
        const href = String((val as { ctaHref?: unknown }).ctaHref || "");
        if (href && !isSafeHref(href)) {
          return NextResponse.json({ error: "Invalid banner CTA link." }, { status: 400 });
        }
      }
      if (key === "deliveryFeeLkr" || key === "freeDeliveryThresholdLkr" || key === "lowStockThreshold") {
        const num = Number(val);
        if (!Number.isFinite(num) || num < 0) {
          return NextResponse.json({ error: `Invalid numeric value for ${key}.` }, { status: 400 });
        }
      }

      const sanitizedVal = typeof val === "string" ? sanitizeText(val, 5000) : val;
      await updateStoreSetting(key as keyof StoreSettings, sanitizedVal as never);
      appliedKeys.push(key);
    }

    await logAudit({
      userId: session.userId,
      action: "SETTINGS_UPDATE",
      entityType: "Setting",
      details: { keys: appliedKeys },
    });

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Could not save settings" }, { status: 400 });
  }
}
