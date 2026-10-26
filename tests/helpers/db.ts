import { prisma } from '../../src/server/db/client';
import { verifyLiveDatabaseConnection } from '../../src/server/db/test-db-guard';

export async function truncateDatabase() {
  // Fail-closed live verification: ensures live target is strictly an approved disposable database
  await verifyLiveDatabaseConnection(prisma);

  const tablenames = await prisma.$queryRaw<Array<{ tablename: string }>>`
    SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename != '_prisma_migrations';
  `;

  for (const { tablename } of tablenames) {
    try {
      await prisma.$executeRawUnsafe(`TRUNCATE TABLE "${tablename}" CASCADE;`);
    } catch {
      // Ignore truncation errors on non-table views
    }
  }

  // Seed singleton AuditChainHead row for audit serialization
  try {
    await prisma.$executeRawUnsafe(`
      INSERT INTO "AuditChainHead" (id, "currentHeadHash", "sequenceNumber")
      VALUES (1, '0000000000000000000000000000000000000000000000000000000000000000', 0)
      ON CONFLICT (id) DO NOTHING;
    `);
  } catch {
    // Ignore if table does not exist
  }
}
