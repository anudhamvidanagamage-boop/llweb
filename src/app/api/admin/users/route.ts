import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  generateEmailVerificationToken,
  hashPassword,
  logAudit,
  requireAdmin,
  verifySameOrigin,
} from "@/lib/auth";
import { getClientIp, rateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import { isStrongPassword, isValidEmail, sanitizeText } from "@/lib/validation";

export async function POST(request: Request) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }

  const rl = rateLimit(`admin-users:${getClientIp(request)}`, 20, 15 * 60 * 1000);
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
    const body = await request.json();
    const name = sanitizeText(body.name, 100);
    const email = sanitizeText(body.email, 254).toLowerCase();
    const password = String(body.password || "");
    const role = body.role === "OWNER" ? "OWNER" : "STAFF";

    if (!name || !isValidEmail(email)) {
      return NextResponse.json(
        { error: "Valid name and email address are required." },
        { status: 400 }
      );
    }

    if (!isStrongPassword(password)) {
      return NextResponse.json(
        {
          error:
            "Password must be 10-128 characters and include uppercase, lowercase, and a number.",
        },
        { status: 400 }
      );
    }

    const { rawToken, tokenHash, expiresAt } = generateEmailVerificationToken();

    const created = await prisma.user.create({
      data: {
        name,
        email,
        passwordHash: hashPassword(password),
        role,
        emailVerified: null,
        emailVerifyTokenHash: tokenHash,
        emailVerifyExpires: expiresAt,
      },
      select: { id: true, name: true, email: true, role: true, emailVerified: true },
    });

    await logAudit({
      userId: session.userId,
      action: "ADMIN_USER_CREATE",
      entityType: "User",
      entityId: created.id,
      details: { email: created.email, role: created.role },
    });

    const verificationUrl = `/admin/verify-email?token=${encodeURIComponent(rawToken)}`;

    return NextResponse.json({ user: created, verificationUrl }, { status: 201 });
  } catch {
    return NextResponse.json(
      { error: "Could not create user (email may already exist)." },
      { status: 400 }
    );
  }
}
