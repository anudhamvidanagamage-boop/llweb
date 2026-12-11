import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import {
  createSessionCookie,
  getDummyBcryptHash,
  logAudit,
  verifyPassword,
  verifySameOrigin,
} from "@/lib/auth";
import { getClientIp, rateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import { isValidEmail, sanitizeText } from "@/lib/validation";

export async function POST(request: Request) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }

  const ip = getClientIp(request);
  const ipLimit = rateLimit(`login-ip:${ip}`, 10, 15 * 60 * 1000);
  if (!ipLimit.allowed) {
    return NextResponse.json(
      { error: "Too many login attempts. Please try again in 15 minutes." },
      { status: 429, headers: rateLimitHeaders(ipLimit) }
    );
  }

  try {
    const body = await request.json();
    const email = sanitizeText(body.email, 254).toLowerCase();
    const password = String(body.password || "");

    if (!isValidEmail(email) || password.length === 0 || password.length > 128) {
      return NextResponse.json({ error: "Invalid email or password." }, { status: 400 });
    }

    const emailLimit = rateLimit(`login-email:${email}`, 8, 15 * 60 * 1000);
    if (!emailLimit.allowed) {
      return NextResponse.json(
        { error: "Too many login attempts for this account. Please try again later." },
        { status: 429, headers: rateLimitHeaders(emailLimit) }
      );
    }

    const user = await prisma.user.findUnique({ where: { email } });

    // Timing-safe verification: always run bcrypt even when user is missing
    const passwordValid = user
      ? verifyPassword(password, user.passwordHash)
      : verifyPassword(password, getDummyBcryptHash()) && false;

    if (!user || !passwordValid) {
      return NextResponse.json({ error: "Invalid email or password." }, { status: 401 });
    }

    if (!user.emailVerified) {
      return NextResponse.json(
        { error: "Please verify your email address before signing in." },
        { status: 403 }
      );
    }

    await createSessionCookie(user);
    await logAudit({
      userId: user.id,
      action: "ADMIN_LOGIN",
      entityType: "User",
      entityId: user.id,
    });

    return NextResponse.json({
      user: { id: user.id, email: user.email, name: user.name, role: user.role },
    });
  } catch {
    return NextResponse.json({ error: "Login failed." }, { status: 500 });
  }
}
