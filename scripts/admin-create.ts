import "dotenv/config";
import { AdminSessionService } from "../src/admin/admin-session.service";
import { PrismaService } from "../src/prisma/prisma.service";

/**
 * Creates the first super admin. There is intentionally no signup endpoint.
 *
 * Usage:
 *   ADMIN_EMAIL="you@example.com" npm run admin:create
 *   ADMIN_EMAIL="finance@example.com" ADMIN_ROLE=finance npm run admin:create
 *
 * A one-time temporary password is printed. The admin must change it on first
 * login before any other admin API call is accepted.
 */

const prisma = new PrismaService();
const sessions = new AdminSessionService(prisma);

async function main() {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");

  const email = (process.env.ADMIN_EMAIL || "").trim().toLowerCase();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("ADMIN_EMAIL must be a valid email address");
  }

  const role = (process.env.ADMIN_ROLE || "admin").trim();
  if (!["admin", "finance"].includes(role)) {
    throw new Error("ADMIN_ROLE must be admin or finance");
  }

  await prisma.$connect();
  const existing = await prisma.adminUser.findUnique({ where: { email } });
  if (existing) {
    throw new Error(`An admin with email ${email} already exists (${existing.id}).`);
  }

  const result = await sessions.createAdmin({
    email,
    role: role as "admin" | "finance",
  });

  const adminUi = (process.env.ADMIN_UI_ORIGIN || "http://localhost:3400").replace(/\/+$/, "");

  console.log("");
  console.log("Super admin created.");
  console.log("  id:   ", result.admin.id);
  console.log("  email:", result.admin.email);
  console.log("  role: ", result.admin.role);
  console.log("");
  console.log("Temporary password (shown once; must be changed on first login):");
  console.log("  " + result.temporaryPassword);
  console.log("");
  console.log(`Sign in at ${adminUi}/login`);
  console.log("");
}

main()
  .catch((e) => {
    console.error(`\n${e instanceof Error ? e.message : e}`);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
