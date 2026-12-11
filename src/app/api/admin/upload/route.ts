import { NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import sharp from "sharp";
import { put } from "@vercel/blob";
import { requireAdmin, verifySameOrigin } from "@/lib/auth";
import { getClientIp, rateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import { detectFileSignature, sanitizeText } from "@/lib/validation";

export async function POST(request: Request) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }

  const rl = rateLimit(`admin-upload:${getClientIp(request)}`, 30, 15 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many uploads. Please wait." },
      { status: 429, headers: rateLimitHeaders(rl) }
    );
  }

  try {
    await requireAdmin();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const formData = await request.formData();
    const files = formData.getAll("files");
    if (!files.length || files.length > 10) {
      return NextResponse.json(
        { error: "Upload between 1 and 10 images per request." },
        { status: 400 }
      );
    }

    const uploaded: Array<{ url: string; altText: string }> = [];

    for (const item of files) {
      if (!(item instanceof File)) continue;
      if (item.size === 0 || item.size > 10 * 1024 * 1024) {
        return NextResponse.json(
          { error: "Each image must be under 10 MB." },
          { status: 400 }
        );
      }

      const inputBuf = Buffer.from(await item.arrayBuffer());
      const detected = detectFileSignature(inputBuf);
      if (detected !== "jpeg" && detected !== "png" && detected !== "webp") {
        return NextResponse.json(
          { error: "Only verified JPG, PNG, or WebP images are permitted." },
          { status: 400 }
        );
      }

      const filename = `saree-${Date.now()}-${crypto.randomBytes(6).toString("hex")}.webp`;
      const altText =
        sanitizeText(item.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " "), 140) ||
        "Luxe Loomie saree";

      const webpBuf = await sharp(inputBuf)
        .rotate()
        .resize({ width: 1600, height: 2000, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 84 })
        .toBuffer();

      let url: string;

      if (process.env.BLOB_READ_WRITE_TOKEN) {
        const blob = await put(`products/${filename}`, webpBuf, {
          access: "public",
          contentType: "image/webp",
        });
        url = blob.url;
      } else if (process.env.VERCEL) {
        const compactBuf = await sharp(inputBuf)
          .rotate()
          .resize({ width: 900, height: 1125, fit: "inside", withoutEnlargement: true })
          .webp({ quality: 75 })
          .toBuffer();
        url = `data:image/webp;base64,${compactBuf.toString("base64")}`;
      } else {
        const dir = path.join(process.cwd(), "public", "uploads", "products");
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(path.join(dir, filename), webpBuf);
        url = `/uploads/products/${filename}`;
      }

      uploaded.push({ url, altText });
    }

    return NextResponse.json({ files: uploaded });
  } catch {
    return NextResponse.json({ error: "Image processing failed" }, { status: 500 });
  }
}
