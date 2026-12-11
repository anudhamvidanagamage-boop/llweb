import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifySameOrigin } from "@/lib/auth";
import { getClientIp, rateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import { isValidEmail, isValidSriLankaPhone, sanitizeText } from "@/lib/validation";

export async function POST(request: Request) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }

  const rl = rateLimit(`optin:${getClientIp(request)}`, 15, 15 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Please wait." },
      { status: 429, headers: rateLimitHeaders(rl) }
    );
  }

  try {
    const body = await request.json();
    const name = sanitizeText(body.name || "Guest", 100);
    const phone = sanitizeText(body.phone, 24);
    const email = body.email ? sanitizeText(body.email, 254).toLowerCase() : null;

    if (!phone && !email) {
      return NextResponse.json(
        { error: "Please provide a WhatsApp number or email address." },
        { status: 400 }
      );
    }
    if (phone && !isValidSriLankaPhone(phone)) {
      return NextResponse.json({ error: "Please enter a valid WhatsApp number." }, { status: 400 });
    }
    if (email && !isValidEmail(email)) {
      return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 });
    }

    const lookupPhone = phone || `email:${email}`;
    await prisma.customer.upsert({
      where: { phone: lookupPhone },
      update: {
        name: name || undefined,
        email: email || undefined,
        optInWhatsApp: Boolean(phone),
        optInEmail: Boolean(email),
      },
      create: {
        name: name || "Subscriber",
        phone: lookupPhone,
        email,
        optInWhatsApp: Boolean(phone),
        optInEmail: Boolean(email),
      },
    });

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Could not save your preference." }, { status: 500 });
  }
}
