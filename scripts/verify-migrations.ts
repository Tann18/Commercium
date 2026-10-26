import { PrismaClient } from '@prisma/client';
import { validateTestDatabaseUrl, assertNotProtectedDatabase } from '../src/server/db/test-db-guard';

// 17 Required Triggers
export const expectedTriggers = [
  'enforce_coordinator_role',
  'enforce_two_coordinators_limit',
  'enforce_judge_role',
  'trg_scoring_rule_immutability',
  'trg_criterion_immutability',
  'enforce_score_integrity',
  'trg_score_deletion_protection',
  'trg_criterion_score_immutability',
  'trg_evaluation_round_match',
  'trg_evaluation_judge_assignment',
  'trg_evaluation_revision_immutability',
  'trg_submission_version_immutability',
  'trg_submission_version_delete_protection',
  'enforce_submission_version_match',
  'trg_published_result_immutability',
  'trg_room_activation',
  'trg_active_room_coordinator_removal',
];

// 3 Required Stored Procedures
export const expectedProcs = ['round_half_even', 'finalize_submission_attempt', 'append_audit_log_entry'];

// 28 Named CHECK Constraints across full migration chain
export const expectedConstraints = [
  'check_attempt_max_bytes_positive',
  'check_criterion_max_marks_positive',
  'check_criterion_weight_non_negative',
  'check_duration_ms_non_negative',
  'check_event_chronology',
  'check_publication_lifecycle',
  'check_publication_separation_of_duties',
  'check_round_chronology',
  'check_round_grace_non_negative',
  'check_round_max_bytes_positive',
  'check_rounding_decimals_range',
  'check_score_non_negative',
  'check_singleton_head_id',
  'check_round_required_judges_positive',
  'check_round_weight_non_negative',
  'check_rule_required_judges_positive',
  'check_judge_assignment_weight_positive',
  'check_top_n_positive',
  'check_percentage_threshold_range',
  'check_score_threshold_non_negative',
  'check_announcement_round_requires_room',
  'check_announcement_title_length',
  'check_announcement_body_length',
  'check_announcement_published_details',
  'check_announcement_archived_details',
  'check_discrepancy_review_reason_length',
  'check_round_monitoring_threshold',
  'check_activity_incident_review_reason_length',
];

export async function verifyDatabaseInvariants(prisma: PrismaClient, label: string) {
  console.log(`\n--- Inspecting Database Invariants: [${label}] ---`);

  // 1. Verify Triggers
  const triggerRows = await prisma.$queryRaw<Array<{ tgname: string; relname: string }>>`
    SELECT t.tgname, c.relname 
    FROM pg_trigger t 
    JOIN pg_class c ON t.tgrelid = c.oid 
    WHERE NOT t.tgisinternal;
  `;

  const foundTriggers = new Set(triggerRows.map((r) => r.tgname));
  for (const t of expectedTriggers) {
    if (!foundTriggers.has(t)) {
      throw new Error(`[${label}] MISSING REQUIRED TRIGGER: ${t}`);
    }
  }
  console.log(`  ✅ All ${expectedTriggers.length} required triggers verified.`);

  // 2. Verify Stored Procedures
  const procRows = await prisma.$queryRaw<Array<{ proname: string }>>`
    SELECT proname FROM pg_proc WHERE proname IN ('round_half_even', 'finalize_submission_attempt', 'append_audit_log_entry');
  `;
  const foundProcs = new Set(procRows.map((r) => r.proname));
  for (const p of expectedProcs) {
    if (!foundProcs.has(p)) {
      throw new Error(`[${label}] MISSING REQUIRED STORED PROCEDURE: ${p}`);
    }
  }
  console.log(`  ✅ All ${expectedProcs.length} required procedures verified.`);

  // 3. Verify Engine CHECK Constraints (All 13 Named Constraints)
  const constraintRows = await prisma.$queryRaw<Array<{ conname: string }>>`
    SELECT conname FROM pg_constraint WHERE contype = 'c';
  `;
  const foundConstraints = new Set(constraintRows.map((r) => r.conname));
  for (const c of expectedConstraints) {
    if (!foundConstraints.has(c)) {
      throw new Error(`[${label}] MISSING REQUIRED CHECK CONSTRAINT: ${c}`);
    }
  }
  console.log(`  ✅ All ${expectedConstraints.length} required named CHECK constraints verified.`);

  // 4. Verify AuditChainHead Singleton Row and Chain Invariants
  const headRows = await prisma.$queryRaw<Array<{ id: number; currentHeadHash: string; sequenceNumber: bigint }>>`
    SELECT id, "currentHeadHash", "sequenceNumber" FROM "AuditChainHead" WHERE id = 1;
  `;
  if (headRows.length === 0) {
    throw new Error(`[${label}] MISSING REQUIRED AuditChainHead singleton row (id = 1)`);
  }
  const head = headRows[0];
  if (!/^[0-9a-f]{64}$/i.test(head.currentHeadHash)) {
    throw new Error(`[${label}] INVALID AuditChainHead hash format: ${head.currentHeadHash}`);
  }
  if (head.sequenceNumber < 0n) {
    throw new Error(`[${label}] INVALID negative sequenceNumber in AuditChainHead`);
  }

  // Verify AuditLog sequence invariants
  const logStats = await prisma.$queryRaw<Array<{ total_count: bigint; max_seq: bigint | null; distinct_seq: bigint }>>`
    SELECT 
      COUNT(*) AS total_count,
      MAX("sequenceNumber") AS max_seq,
      COUNT(DISTINCT "sequenceNumber") AS distinct_seq
    FROM "AuditLog";
  `;
  const stats = logStats[0];
  if (stats.total_count > 0n) {
    if (stats.total_count !== stats.distinct_seq) {
      throw new Error(`[${label}] AUDIT INVARIANT VIOLATION: Duplicate sequence numbers detected in AuditLog`);
    }
    if (stats.max_seq !== stats.total_count) {
      throw new Error(`[${label}] AUDIT INVARIANT VIOLATION: Sequence gap detected in AuditLog`);
    }
    if (head.sequenceNumber !== stats.max_seq) {
      throw new Error(`[${label}] AUDIT INVARIANT VIOLATION: Head sequence ${head.sequenceNumber} does not match AuditLog max ${stats.max_seq}`);
    }
  } else {
    if (head.sequenceNumber !== 0n) {
      throw new Error(`[${label}] AUDIT INVARIANT VIOLATION: Genesis state sequenceNumber must be 0 when AuditLog is empty`);
    }
  }

  console.log(`  ✅ AuditChainHead singleton and chain invariants verified (head: ${head.currentHeadHash.slice(0, 16)}..., seq: ${head.sequenceNumber}).`);
}

function sanitizeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.username ? parsed.username + '@' : ''}${parsed.host}${parsed.pathname}`;
  } catch {
    return 'URL_REDACTED';
  }
}

async function main() {
  const isTest = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true' || process.env.PLAYWRIGHT === 'true';
  const primaryUrl = isTest
    ? (process.env.TEST_DATABASE_URL || process.env.DATABASE_URL)
    : process.env.DATABASE_URL;

  if (!primaryUrl) {
    throw new Error('DATABASE_URL environment variable is required.');
  }

  const secondaryUrl = process.env.SECONDARY_DATABASE_URL || process.env.SHADOW_DATABASE_URL;

  if (isTest) {
    validateTestDatabaseUrl(primaryUrl);
    if (secondaryUrl) {
      validateTestDatabaseUrl(secondaryUrl);
    }
  }

  const isDualMode = Boolean(secondaryUrl && secondaryUrl !== primaryUrl);

  console.log('================================================================');
  console.log(`COMMERCIUM DATABASE ENGINE MIGRATION & INVARIANT VERIFIER`);
  console.log(`Mode: ${isDualMode ? 'DUAL-DATABASE VERIFICATION' : 'SINGLE-DATABASE TARGET VERIFICATION'}`);
  console.log('================================================================');

  const primaryClient = new PrismaClient({
    datasources: { db: { url: primaryUrl } },
  });

  try {
    await verifyDatabaseInvariants(primaryClient, `Primary: ${sanitizeUrl(primaryUrl)}`);
  } finally {
    await primaryClient.$disconnect();
  }

  if (isDualMode && secondaryUrl) {
    const secondaryClient = new PrismaClient({
      datasources: { db: { url: secondaryUrl } },
    });
    try {
      await verifyDatabaseInvariants(secondaryClient, `Secondary: ${sanitizeUrl(secondaryUrl)}`);
    } finally {
      await secondaryClient.$disconnect();
    }
    console.log('\n🎉 DUAL-DATABASE VERIFICATION PASSED: All invariants verified across both independent databases.');
  } else {
    console.log(`\n🎉 TARGET DATABASE VERIFICATION PASSED: All ${expectedTriggers.length} triggers, 3 routines, ${expectedConstraints.length} check constraints, and audit invariants verified.`);
    console.log('ℹ️  Note: Executed in single-database mode. For dual-database parity checks, provide SECONDARY_DATABASE_URL.');
  }
}

if (require.main === module) {
  main().catch((e) => {
    console.error('\n❌ Migration verification failed:', e);
    process.exit(1);
  });
}
