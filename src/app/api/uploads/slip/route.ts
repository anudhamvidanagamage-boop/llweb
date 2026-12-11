import { NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import sharp from "sharp";
import { put } from "@vercel/blob";
import { verifySameOrigin } from "@/lib/auth";
import { getClientIp, rateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import { detectFileSignature, hasDangerousPdfContent } from "@/lib/validation";

export async function POST(request: Request) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }

  const rl = rateLimit(`upload-slip:${getClientIp(request)}`, 10, 15 * 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many uploads. Please wait before trying again." },
      { status: 429, headers: rateLimitHeaders(rl) }
    );
  }

  try {
    const formData = await request.formData();
    const file = formData.get("file");
    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: "No file uploaded" }, { status: 400 });
    }
    if (file.size === 0 || file.size > 5 * 1024 * 1024) {
      return NextResponse.json({ error: "File must be under 5 MB" }, { status: 400 });
    }

    const rawBuf = Buffer.from(await file.arrayBuffer());
    const detected = detectFileSignature(rawBuf);
    if (!detected) {
      return NextResponse.json(
        { error: "Invalid file signature. Only JPG, PNG, WebP, or PDF allowed." },
        { status: 400 }
      );
    }

    let safeBuffer: Buffer;
    let ext: string;
    let contentType: string;

    if (detected === "pdf") {
      if (hasDangerousPdfContent(rawBuf)) {
        return NextResponse.json(
          { error: "PDF contains unsupported active scripts." },
          { status: 400 }
        );
      }
      safeBuffer = rawBuf;
      ext = "pdf";
      contentType = "application/pdf";
    } else {
      // Re-encode raster image via sharp to strip EXIF/GPS and neutralize polyglots
      safeBuffer = await sharp(rawBuf)
        .rotate()
        .resize({ width: 1600, height: 2200, fit: "inside", withoutEnlargement: true })
        .webp({ quality: 82 })
        .toBuffer();
      ext = "webp";
      contentType = "image/webp";
    }

    const filename = `slip-${Date.now()}-${crypto.randomBytes(8).toString("hex")}.${ext}`;
    let url: string;

    if (process.env.BLOB_READ_WRITE_TOKEN) {
      const blob = await put(`slips/${filename}`, safeBuffer, {
        access: "public",
        contentType,
      });
      url = blob.url;
    } else if (process.env.VERCEL) {
      url = `data:${contentType};base64,${safeBuffer.toString("base64")}`;
    } else {
      const dir = path.join(process.cwd(), "public", "uploads", "slips");
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, filename), safeBuffer);
      url = `/uploads/slips/${filename}`;
    }

    return NextResponse.json({ url });
  } catch {
    return NextResponse.json({ error: "Upload failed" }, { status: 500 });
  }
}
