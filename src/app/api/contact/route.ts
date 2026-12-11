import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { verifySameOrigin } from "@/lib/auth";
import { getClientIp, rateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import { isValidEmail, isValidSriLankaPhone, sanitizeText } from "@/lib/validation";

export async function POST(request: Request) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }

  const rl = rateLimit(`contact:${getClientIp(request)}`, 10, 15 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many enquiries. Please try again later." },
      { status: 429, headers: rateLimitHeaders(rl) }
    );
  }

  try {
    const body = await request.json();
    const name = sanitizeText(body.name, 100);
    const phone = sanitizeText(body.phone, 24);
    const email = body.email ? sanitizeText(body.email, 254).toLowerCase() : "";
    const message = sanitizeText(body.message, 2000);

    if (!name || !isValidSriLankaPhone(phone) || message.length < 5) {
      return NextResponse.json(
        { error: "Please provide a valid name, phone number, and message." },
        { status: 400 }
      );
    }
    if (email && !isValidEmail(email)) {
      return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 });
    }

    await prisma.auditLog.create({
      data: {
        action: "CONTACT_ENQUIRY",
        entityType: "Enquiry",
        detailsJson: JSON.stringify({ name, phone, email, message }),
      },
    });

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Could not send enquiry." }, { status: 500 });
  }
}
