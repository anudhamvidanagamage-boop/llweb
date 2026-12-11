import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getStoreSettings } from "@/lib/settings";
import { verifySameOrigin } from "@/lib/auth";
import { SRI_LANKA_DISTRICTS } from "@/lib/constants";
import { getClientIp, rateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import {
  isSafeUploadUrl,
  isValidEmail,
  isValidSriLankaPhone,
  sanitizeText,
} from "@/lib/validation";

const ALLOWED_DISTRICTS = new Set<string>(SRI_LANKA_DISTRICTS);
const ALLOWED_METHODS = new Set(["BANK_TRANSFER", "COD", "CARD_LINK"]);

export async function POST(request: Request) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }

  const rl = rateLimit(`orders:${getClientIp(request)}`, 15, 15 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many order attempts. Please wait a few minutes." },
      { status: 429, headers: rateLimitHeaders(rl) }
    );
  }

  try {
    const body = await request.json();
    const name = sanitizeText(body.name, 100);
    const phone = sanitizeText(body.phone, 24);
    const email = body.email ? sanitizeText(body.email, 254).toLowerCase() : "";
    const address = sanitizeText(body.address, 400);
    const district = sanitizeText(body.district, 60);
    const paymentMethod = sanitizeText(body.paymentMethod, 20) as
      | "BANK_TRANSFER"
      | "COD"
      | "CARD_LINK";
    const slipUrl = body.slipUrl ? String(body.slipUrl).trim() : "";
    const optInWhatsApp = Boolean(body.optInWhatsApp);
    const items = Array.isArray(body.items) ? body.items : [];

    if (!name || name.length < 2 || !address || address.length < 5) {
      return NextResponse.json({ error: "Please complete all delivery fields." }, { status: 400 });
    }
    if (!isValidSriLankaPhone(phone)) {
      return NextResponse.json({ error: "Please enter a valid phone number." }, { status: 400 });
    }
    if (email && !isValidEmail(email)) {
      return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 });
    }
    if (!ALLOWED_DISTRICTS.has(district)) {
      return NextResponse.json({ error: "Please select a valid Sri Lankan district." }, { status: 400 });
    }
    if (!ALLOWED_METHODS.has(paymentMethod)) {
      return NextResponse.json({ error: "Invalid payment method." }, { status: 400 });
    }
    if (items.length === 0 || items.length > 30) {
      return NextResponse.json({ error: "Your bag is empty or exceeds item limit." }, { status: 400 });
    }

    const settings = await getStoreSettings();
    if (paymentMethod === "COD" && !settings.codEnabled) {
      return NextResponse.json({ error: "Cash on delivery is currently unavailable." }, { status: 400 });
    }
    if (paymentMethod === "BANK_TRANSFER") {
      if (!slipUrl || !isSafeUploadUrl(slipUrl)) {
        return NextResponse.json(
          { error: "Please upload a valid bank transfer slip." },
          { status: 400 }
        );
      }
    }

    const orderResult = await prisma.$transaction(async (tx) => {
      let subtotalLkr = 0;
      let totalQty = 0;
      const lineItems: Array<{
        productId: string;
        productName: string;
        sku: string;
        unitPriceLkr: number;
        quantity: number;
      }> = [];

      for (const reqItem of items) {
        const productId = sanitizeText(reqItem?.productId, 64);
        const qty = Math.floor(Number(reqItem?.quantity) || 0);
        if (!productId || qty < 1 || qty > 20) {
          throw new Error("Invalid item quantity.");
        }

        const product = await tx.product.findUnique({ where: { id: productId } });
        if (!product || product.deletedAt || product.status === "DRAFT" || product.status === "HIDDEN") {
          throw new Error("A selected saree is no longer available.");
        }
        if (product.stock < qty) {
          throw new Error(`Insufficient stock for ${product.name}. Only ${product.stock} left.`);
        }
        subtotalLkr += product.priceLkr * qty;
        totalQty += qty;
        lineItems.push({
          productId: product.id,
          productName: product.name,
          sku: product.sku,
          unitPriceLkr: product.priceLkr,
          quantity: qty,
        });

        const newStock = product.stock - qty;
        await tx.product.update({
          where: { id: product.id },
          data: {
            stock: newStock,
            status: newStock <= 0 ? "SOLD_OUT" : product.status,
          },
        });
      }

      const bundleDiscountLkr =
        settings.bundleRule.enabled && totalQty >= settings.bundleRule.minQty
          ? totalQty * settings.bundleRule.discountPerSareeLkr
          : 0;

      const afterDiscount = Math.max(0, subtotalLkr - bundleDiscountLkr);
      const deliveryFeeLkr =
        settings.deliveryFeeLkr === 0 ||
        (settings.freeDeliveryThresholdLkr > 0 && afterDiscount >= settings.freeDeliveryThresholdLkr)
          ? 0
          : settings.deliveryFeeLkr;

      const totalLkr = afterDiscount + deliveryFeeLkr;

      const customer = await tx.customer.upsert({
        where: { phone },
        update: {
          name,
          email: email || undefined,
          address,
          district,
          optInWhatsApp,
        },
        create: {
          name,
          phone,
          email: email || null,
          address,
          district,
          optInWhatsApp,
        },
      });

      const orderNumber = `LL-${Date.now().toString().slice(-6)}-${Math.floor(100 + Math.random() * 900)}`;

      return tx.order.create({
        data: {
          orderNumber,
          customerId: customer.id,
          status: paymentMethod === "BANK_TRANSFER" ? "PAYMENT_PENDING" : "NEW",
          paymentMethod,
          slipUrl: paymentMethod === "BANK_TRANSFER" ? slipUrl : null,
          slipStatus: paymentMethod === "BANK_TRANSFER" ? "PENDING" : null,
          subtotalLkr,
          deliveryFeeLkr,
          bundleDiscountLkr,
          totalLkr,
          shippingName: name,
          shippingPhone: phone,
          shippingAddress: address,
          shippingDistrict: district,
          items: {
            create: lineItems,
          },
        },
        include: { items: true },
      });
    });

    return NextResponse.json({ order: orderResult }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not place order.";
    const safeMsg =
      message.startsWith("Insufficient stock") ||
      message.startsWith("A selected saree") ||
      message === "Invalid item quantity."
        ? message
        : "Could not place order.";
    return NextResponse.json({ error: safeMsg }, { status: 400 });
  }
}
