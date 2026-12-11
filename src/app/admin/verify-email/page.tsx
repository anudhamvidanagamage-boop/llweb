import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { hashToken, logAudit } from "@/lib/auth";

export const dynamic = "force-dynamic";

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const sp = await searchParams;
  const rawToken = (sp.token || "").trim();

  let status: "verified" | "invalid" = "invalid";
  let verifiedEmail = "";

  if (/^[a-f0-9]{64}$/i.test(rawToken)) {
    const tokenHash = hashToken(rawToken);
    const user = await prisma.user.findFirst({
      where: {
        emailVerifyTokenHash: tokenHash,
        emailVerifyExpires: { gt: new Date() },
      },
      select: { id: true, email: true },
    });

    if (user) {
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
      status = "verified";
      verifiedEmail = user.email;
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-neutral-50 px-4">
      <div className="w-full max-w-md border border-black bg-white p-8 text-center space-y-4">
        <h1 className="font-serif text-3xl">
          {status === "verified" ? "Email Verified" : "Verification Failed"}
        </h1>
        <p className="text-sm text-neutral-600">
          {status === "verified"
            ? `${verifiedEmail} is now verified. You may sign in to the Admin Portal.`
            : "This verification link is invalid or has expired. Ask the store owner to issue a new account."}
        </p>
        <Link
          href="/admin/login"
          className="inline-block bg-black px-6 py-3 text-xs uppercase tracking-[0.2em] text-white hover:bg-neutral-800"
        >
          Go to Admin Login
        </Link>
      </div>
    </div>
  );
}
