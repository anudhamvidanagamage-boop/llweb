import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { logAudit, requireAdmin, verifySameOrigin } from "@/lib/auth";
import { ORDER_STATUSES } from "@/lib/constants";
import { getClientIp, rateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import { sanitizeText } from "@/lib/validation";

const VALID_ORDER_STATUSES = new Set<string>(ORDER_STATUSES);
const VALID_SLIP_STATUSES = new Set(["PENDING", "APPROVED", "REJECTED"]);

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }
  const rl = rateLimit(`admin-orders:${getClientIp(request)}`, 60, 15 * 60 * 1000);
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

  const { id } = await params;
  const body = await request.json();

  const existing = await prisma.order.findUnique({
    where: { id },
    include: { items: true },
  });
  if (!existing) return NextResponse.json({ error: "Order not found" }, { status: 404 });

  const nextStatus = body.status ? sanitizeText(body.status, 32) : existing.status;
  if (!VALID_ORDER_STATUSES.has(nextStatus)) {
    return NextResponse.json({ error: "Invalid order status" }, { status: 400 });
  }

  const nextSlipStatus =
    body.slipStatus !== undefined ? sanitizeText(body.slipStatus, 24) : existing.slipStatus;
  if (nextSlipStatus && !VALID_SLIP_STATUSES.has(nextSlipStatus)) {
    return NextResponse.json({ error: "Invalid slip status" }, { status: 400 });
  }

  const updated = await prisma.$transaction(async (tx) => {
    const wasCancelled = existing.status === "CANCELLED" || existing.status === "RETURNED";
    const willCancel = nextStatus === "CANCELLED" || nextStatus === "RETURNED";
    if (!wasCancelled && willCancel) {
      for (const item of existing.items) {
        await tx.product.update({
          where: { id: item.productId },
          data: {
            stock: { increment: item.quantity },
            status: "ACTIVE",
          },
        });
      }
    }

    return tx.order.update({
      where: { id },
      data: {
        status: nextStatus,
        slipStatus: nextSlipStatus,
        courier: body.courier !== undefined ? sanitizeText(body.courier, 80) : existing.courier,
        trackingNumber:
          body.trackingNumber !== undefined
            ? sanitizeText(body.trackingNumber, 80)
            : existing.trackingNumber,
        internalNotes:
          body.internalNotes !== undefined
            ? sanitizeText(body.internalNotes, 1000)
            : existing.internalNotes,
      },
      include: { items: true, customer: true },
    });
  });

  await logAudit({
    userId: session.userId,
    action: "ORDER_UPDATE",
    entityType: "Order",
    entityId: id,
    details: {
      fromStatus: existing.status,
      toStatus: updated.status,
      slipStatus: updated.slipStatus,
    },
  });

  return NextResponse.json({ order: updated });
}
