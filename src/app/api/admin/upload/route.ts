import { NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import sharp from "sharp";
import { put } from "@vercel/blob";
import { requireAdmin, verifySameOrigin } from "@/lib/auth";

export async function POST(request: Request) {
  if (!verifySameOrigin(request)) {
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }
  try {
    await requireAdmin();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const formData = await request.formData();
    const files = formData.getAll("files");
    if (!files.length) {
      return NextResponse.json({ error: "No files uploaded" }, { status: 400 });
    }

    const uploaded: Array<{ url: string; altText: string }> = [];

    for (const item of files) {
      if (!(item instanceof File)) continue;
      if (item.size > 12 * 1024 * 1024) continue;

      const inputBuf = Buffer.from(await item.arrayBuffer());
      const filename = `saree-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.webp`;
      const altText = item.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");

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
        // Fallback when deployed on Vercel without Vercel Blob configured yet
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
