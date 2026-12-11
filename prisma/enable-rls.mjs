import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

// Strict static allowlist of application tables (never interpolated from user input)
const TABLES = [
  "Product",
  "ProductImage",
  "Customer",
  "Order",
  "OrderItem",
  "Event",
  "User",
  "Setting",
  "AuditLog",
];

async function main() {
  console.log("Enabling PostgreSQL Row-Level Security (RLS) on all tables...");

  for (const table of TABLES) {
    await prisma.$executeRawUnsafe(`ALTER TABLE public."${table}" ENABLE ROW LEVEL SECURITY;`);
    await prisma.$executeRawUnsafe(`REVOKE ALL ON TABLE public."${table}" FROM PUBLIC;`);
    await prisma.$executeRawUnsafe(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_policies
          WHERE schemaname = 'public' AND tablename = '${table}' AND policyname = 'app_owner_access'
        ) THEN
          CREATE POLICY app_owner_access ON public."${table}"
            FOR ALL
            USING (current_user = current_setting('role', true) OR current_user = session_user)
            WITH CHECK (current_user = current_setting('role', true) OR current_user = session_user);
        END IF;
      END
      $$;
    `);
  }

  console.log("PostgreSQL RLS enabled on", TABLES.length, "tables.");
}

main()
  .catch((err) => {
    console.error("RLS setup warning:", err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
