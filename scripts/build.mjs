import { execSync } from "node:child_process";

const npx = process.platform === "win32" ? "npx.cmd" : "npx";
const run = (cmd) => execSync(cmd, { stdio: "inherit" });

run(`${npx} prisma generate`);

const dbUrl = process.env.DATABASE_URL || "";
if (dbUrl.startsWith("postgresql://") || dbUrl.startsWith("postgres://")) {
  console.log("PostgreSQL DATABASE_URL detected — pushing schema and seeding...");
  run(`${npx} prisma db push --skip-generate`);
  run("node prisma/seed.mjs");
} else {
  console.log("Skipping prisma db push & seed (no PostgreSQL DATABASE_URL set).");
}

run(`${npx} next build`);
