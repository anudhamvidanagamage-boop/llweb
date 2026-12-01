import { NextResponse } from "next/server";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { put } from "@vercel/blob";

const MIME_BY_EXT: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  pdf: "application/pdf",
};

export async function POST(request: Request) {
  try {
    const formData = await request.formData();
    const file = formData.get("file");
    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: "No file uploaded" }, { status: 400 });
    }
    if (file.size > 5 * 1024 * 1024) {
      return NextResponse.json({ error: "File must be under 5 MB" }, { status: 400 });
    }

    const ext = file.name.split(".").pop()?.toLowerCase() || "jpg";
    if (!MIME_BY_EXT[ext]) {
      return NextResponse.json({ error: "Only JPG, PNG, WebP, or PDF allowed" }, { status: 400 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const filename = `slip-${Date.now()}-${crypto.randomBytes(4).toString("hex")}.${ext}`;
    const contentType = MIME_BY_EXT[ext];

    let url: string;

    if (process.env.BLOB_READ_WRITE_TOKEN) {
      const blob = await put(`slips/${filename}`, buffer, {
        access: "public",
        contentType,
      });
      url = blob.url;
    } else if (process.env.VERCEL) {
      url = `data:${contentType};base64,${buffer.toString("base64")}`;
    } else {
      const dir = path.join(process.cwd(), "public", "uploads", "slips");
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, filename), buffer);
      url = `/uploads/slips/${filename}`;
    }

    return NextResponse.json({ url });
  } catch {
    return NextResponse.json({ error: "Upload failed" }, { status: 500 });
  }
}
