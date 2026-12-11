import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifySameOrigin } from "@/lib/auth";
import { getClientIp, rateLimit } from "@/lib/rate-limit";
import { sanitizeText } from "@/lib/validation";

const ALLOWED_TYPES = new Set([
  "PAGE_VIEW",
  "PRODUCT_VIEW",
  "ADD_TO_CART",
  "CHECKOUT_START",
  "ORDER_PAID",
  "WHATSAPP_CLICK",
  "WISHLIST_ADD",
]);

function detectDevice(ua: string): string {
  const lower = ua.toLowerCase();
  if (/ipad|tablet|playbook|silk/.test(lower)) return "tablet";
  if (/mobile|iphone|ipod|android/.test(lower)) return "mobile";
  return "desktop";
}

function detectSource(referrer: string, utmSource?: string): string {
  if (utmSource) {
    const s = utmSource.toLowerCase();
    if (s.includes("fb") || s.includes("facebook")) return "facebook";
    if (s.includes("ig") || s.includes("instagram")) return "instagram";
    if (s.includes("tiktok")) return "tiktok";
    if (s.includes("whatsapp") || s.includes("wa")) return "whatsapp";
    if (s.includes("google") || s.includes("search")) return "search";
  }
  const ref = referrer.toLowerCase();
  if (ref.includes("facebook.com") || ref.includes("fb.com")) return "facebook";
  if (ref.includes("instagram.com")) return "instagram";
  if (ref.includes("tiktok.com")) return "tiktok";
  if (ref.includes("whatsapp.com") || ref.includes("wa.me")) return "whatsapp";
  if (ref.includes("google.") || ref.includes("bing.") || ref.includes("yahoo.")) return "search";
  return "direct";
}

export async function POST(request: Request) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }

  const rl = rateLimit(`events:${getClientIp(request)}`, 120, 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json({ ok: false }, { status: 429 });
  }

  try {
    const body = await request.json();
    const type = sanitizeText(body.type, 32);
    if (!ALLOWED_TYPES.has(type)) {
      return NextResponse.json({ error: "Invalid event type" }, { status: 400 });
    }

    const ua = request.headers.get("user-agent") || "";
    const referrer = sanitizeText(body.referrer || request.headers.get("referer") || "", 500);
    const rawPath = sanitizeText(body.path || "/", 200);
    const safePath = rawPath.startsWith("/") ? rawPath : "/";
    const productId = body.productId ? sanitizeText(body.productId, 64) : null;
    const sessionId = body.sessionId ? sanitizeText(body.sessionId, 64) : null;

    await prisma.event.create({
      data: {
        type,
        path: safePath,
        productId,
        source: detectSource(referrer, body.utmSource ? sanitizeText(body.utmSource, 64) : undefined),
        device: detectDevice(ua),
        sessionId,
      },
    });

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ ok: false }, { status: 500 });
  }
}
