import crypto from "crypto";
import bcrypt from "bcryptjs";
import { cookies } from "next/headers";
import { prisma } from "./prisma";
import { rateLimit } from "./rate-limit";

if (typeof window !== "undefined") {
  throw new Error("auth.ts must only be imported on the server.");
}

const COOKIE_NAME = "ll_admin_session";
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7; // 7 days
const DEV_FALLBACK_SECRET = "luxe-loomie-dev-only-secret-do-not-use-in-production-2026";

let cachedDummyHash: string | null = null;
export function getDummyBcryptHash(): string {
  if (!cachedDummyHash) {
    cachedDummyHash = bcrypt.hashSync("luxe-loomie-timing-guard", 12);
  }
  return cachedDummyHash;
}

function getAuthSecret(): string {
  const secret = process.env.AUTH_SECRET;
  if (process.env.NODE_ENV === "production") {
    if (!secret || secret.length < 32) {
      throw new Error("AUTH_SECRET must be configured with at least 32 characters in production.");
    }
    return secret;
  }
  return secret && secret.length >= 32 ? secret : DEV_FALLBACK_SECRET;
}

export interface SessionPayload {
  userId: string;
  email: string;
  name: string;
  role: "OWNER" | "STAFF";
  exp: number;
}

export function hashPassword(password: string): string {
  return bcrypt.hashSync(password, 12);
}

export function verifyPassword(password: string, hash: string): boolean {
  return bcrypt.compareSync(password, hash);
}

export function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export function generateEmailVerificationToken(): {
  rawToken: string;
  tokenHash: string;
  expiresAt: Date;
} {
  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  return { rawToken, tokenHash, expiresAt };
}

function signToken(payload: SessionPayload): string {
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto
    .createHmac("sha256", getAuthSecret())
    .update(data)
    .digest("base64url");
  return `${data}.${sig}`;
}

export function verifyToken(token: string): SessionPayload | null {
  try {
    const [data, sig] = token.split(".");
    if (!data || !sig) return null;
    const expectedSig = crypto
      .createHmac("sha256", getAuthSecret())
      .update(data)
      .digest("base64url");
    const sigBuf = Buffer.from(sig);
    const expectedBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return null;
    }
    const payload = JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as SessionPayload;
    if (!payload.exp || Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

export async function createSessionCookie(user: {
  id: string;
  email: string;
  name: string;
  role: string;
}) {
  const payload: SessionPayload = {
    userId: user.id,
    email: user.email,
    name: user.name,
    role: user.role === "OWNER" ? "OWNER" : "STAFF",
    exp: Date.now() + SESSION_MAX_AGE_SECONDS * 1000,
  };
  const token = signToken(payload);
  const cookieStore = await cookies();
  cookieStore.set(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
}

export async function clearSessionCookie() {
  const cookieStore = await cookies();
  cookieStore.delete(COOKIE_NAME);
}

export async function getSessionUser(): Promise<SessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(COOKIE_NAME)?.value;
  if (!token) return null;
  return verifyToken(token);
}

export async function requireAdmin(requiredRole?: "OWNER"): Promise<SessionPayload> {
  const session = await getSessionUser();
  if (!session) {
    throw new Error("UNAUTHORIZED");
  }

  // Live server-side permission & verification check against database
  const dbUser = await prisma.user.findUnique({
    where: { id: session.userId },
    select: { id: true, email: true, name: true, role: true, emailVerified: true },
  });

  if (!dbUser || !dbUser.emailVerified) {
    throw new Error("UNAUTHORIZED");
  }

  const liveRole: "OWNER" | "STAFF" = dbUser.role === "OWNER" ? "OWNER" : "STAFF";
  if (requiredRole === "OWNER" && liveRole !== "OWNER") {
    throw new Error("FORBIDDEN");
  }

  return {
    userId: dbUser.id,
    email: dbUser.email,
    name: dbUser.name,
    role: liveRole,
    exp: session.exp,
  };
}

export async function logAudit(params: {
  userId?: string;
  action: string;
  entityType: string;
  entityId?: string;
  details?: unknown;
}) {
  await prisma.auditLog.create({
    data: {
      userId: params.userId ?? null,
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId ?? null,
      detailsJson: params.details ? JSON.stringify(params.details) : null,
    },
  });
}

export function checkLoginRateLimit(key: string): boolean {
  return rateLimit(`login:${key}`, 8, 15 * 60 * 1000).allowed;
}

export function getAllowedOrigins(host: string | null): Set<string> {
  const allowed = new Set<string>();
  if (host) {
    allowed.add(`https://${host}`);
    if (process.env.NODE_ENV !== "production") {
      allowed.add(`http://${host}`);
    }
  }
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL;
  if (siteUrl) {
    try {
      allowed.add(new URL(siteUrl).origin);
    } catch {
      // ignore invalid URL
    }
  }
  allowed.add("https://llweb-dusky.vercel.app");
  if (process.env.NODE_ENV !== "production") {
    allowed.add("http://localhost:3000");
  }
  return allowed;
}

export function verifySameOrigin(request: Request): boolean {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite === "cross-site") {
    return false;
  }

  const host = request.headers.get("host");
  const allowed = getAllowedOrigins(host);
  const origin = request.headers.get("origin");
  if (origin) {
    return allowed.has(origin);
  }

  const referer = request.headers.get("referer");
  if (referer) {
    try {
      return allowed.has(new URL(referer).origin);
    } catch {
      return false;
    }
  }

  return true;
}
