import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { hashToken, logAudit } from "@/lib/auth";
import { getClientIp, rateLimit, rateLimitHeaders } from "@/lib/rate-limit";

export async function GET(request: Request) {
  const rl = rateLimit(`verify-email:${getClientIp(request)}`, 20, 15 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many verification attempts" },
      { status: 429, headers: rateLimitHeaders(rl) }
    );
  }

  const { searchParams } = new URL(request.url);
  const rawToken = searchParams.get("token")?.trim() || "";
  if (!/^[a-f0-9]{64}$/i.test(rawToken)) {
    return NextResponse.json({ error: "Invalid verification token." }, { status: 400 });
  }

  const tokenHash = hashToken(rawToken);
  const user = await prisma.user.findFirst({
    where: {
      emailVerifyTokenHash: tokenHash,
      emailVerifyExpires: { gt: new Date() },
    },
    select: { id: true, email: true },
  });

  if (!user) {
    return NextResponse.json(
      { error: "Verification link is invalid or has expired." },
      { status: 400 }
    );
  }

  await prisma.user.update({
    where: { id: user.id },
    data: {
      emailVerified: new Date(),
      emailVerifyTokenHash: null,
      emailVerifyExpires: null,
    },
  });

  await logAudit({
    userId: user.id,
    action: "EMAIL_VERIFIED",
    entityType: "User",
    entityId: user.id,
    details: { email: user.email },
  });

  return NextResponse.json({ ok: true, email: user.email });
}
