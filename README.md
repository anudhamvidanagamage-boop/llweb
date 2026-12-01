# Luxe Loomie — Online Storefront & Admin Portal

Sri Lankan handloom elegance, curated with care. Built with **Next.js (App Router)**, **TypeScript**, **Tailwind CSS**, **Prisma ORM (PostgreSQL)**, and **Vercel Blob**.

---

## Deploying to Vercel

### 1. Create a PostgreSQL Database
SQLite does not persist on Vercel's serverless filesystem, so the project is configured for **PostgreSQL** (`prisma/schema.prisma`).
- In the **Vercel Dashboard** → open your project → **Storage** tab → create a **Neon** or **Supabase** Postgres database (free tier works great) and connect it to the project.
- This automatically adds `DATABASE_URL` to your Vercel environment variables.

### 2. Set Environment Variables in Vercel
In **Vercel Project Settings → Environment Variables**, ensure these are set:
- `DATABASE_URL` — PostgreSQL connection string (auto-added if connected via Vercel Storage)
- `AUTH_SECRET` — A long random string (e.g. `openssl rand -hex 32`)
- `NEXT_PUBLIC_SITE_URL` — Your live URL (e.g. `https://luxeloomie.vercel.app`)
- `BLOB_READ_WRITE_TOKEN` *(optional but recommended)* — Connect **Vercel Blob** under the **Storage** tab so uploaded product photos and bank transfer slips are stored on Vercel's CDN. (If omitted, uploads fall back to compressed inline WebP data URLs.)

### 3. Push Schema & Seed the Production Database
Once `DATABASE_URL` is in your local `.env` (or copied from Vercel), run once from your machine:
```bash
npx prisma db push
npm run db:seed
```
This creates all tables, seeds your 5 real saree products (+ 2 placeholder ranges), default store settings, and the initial Owner/Staff accounts.

### 4. Redeploy on Vercel
Push your code to GitHub (`git push`). Vercel automatically runs `npm run build` (`prisma generate && next build`).

---

## Admin Portal (`/admin`)
Not linked publicly and set to `noindex`.

Default seeded accounts (change passwords in production):
- **Owner (full access):** `owner@luxeloomie.lk` / `LuxeLoomie2026!`
- **Staff (products & orders):** `staff@luxeloomie.lk` / `StaffLoomie2026!`

### Common Owner Tasks
- **Add / edit a saree:** `/admin/products` → **Add Saree** (auto-converts uploads to WebP, flags margin below 30%, warns if fewer than 4 photos).
- **Update bank details, WhatsApp number, delivery fee, COD, or bundle rules:** `/admin/settings`.
- **Update homepage hero, seasonal banner, or FAQs:** `/admin/content`.
- **Create additional Staff or Owner logins:** `/admin/settings` → **Admin Users**.

---

## Local Development
```bash
npm install
npx prisma generate
npx prisma db push
npm run db:seed
npm run dev
```
