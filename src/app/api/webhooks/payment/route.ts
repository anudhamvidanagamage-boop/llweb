import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { logAudit } from "@/lib/auth";
import { getClientIp, rateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import { sanitizeText } from "@/lib/validation";
import { verifyWebhookSignature } from "@/lib/webhook";

export async function POST(request: Request) {
  const rl = rateLimit(`webhook-payment:${getClientIp(request)}`, 30, 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Rate limit exceeded" },
      { status: 429, headers: rateLimitHeaders(rl) }
    );
  }

  const rawBody = await request.text();
  if (rawBody.length > 64 * 1024) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413 });
  }

  const sigCheck = verifyWebhookSignature({
    rawBody,
    signatureHeader: request.headers.get("x-webhook-signature"),
    timestampHeader: request.headers.get("x-webhook-timestamp"),
  });

  if (!sigCheck.valid) {
    return NextResponse.json({ error: sigCheck.reason || "Unauthorized" }, { status: 401 });
  }

  try {
    const payload = JSON.parse(rawBody) as {
      event?: string;
      orderNumber?: string;
      reference?: string;
    };

    const eventType = sanitizeText(payload.event, 64);
    const orderNumber = sanitizeText(payload.orderNumber, 40);

    if (!orderNumber || eventType !== "payment.succeeded") {
      return NextResponse.json({ error: "Unsupported webhook payload" }, { status: 400 });
    }

    const order = await prisma.order.findUnique({ where: { orderNumber } });
    if (!order) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    await prisma.order.update({
      where: { id: order.id },
      data: {
        status: "PAID",
        slipStatus: order.paymentMethod === "BANK_TRANSFER" ? "APPROVED" : order.slipStatus,
      },
    });

    await logAudit({
      action: "WEBHOOK_PAYMENT_VERIFIED",
      entityType: "Order",
      entityId: order.id,
      details: {
        orderNumber,
        reference: sanitizeText(payload.reference, 80) || undefined,
      },
    });

    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Invalid webhook JSON" }, { status: 400 });
  }
}
