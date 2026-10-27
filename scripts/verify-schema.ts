import { execSync } from 'child_process';
import { prisma } from '../src/server/db/client';

async function verifySchema() {
  console.log('--- Verifying Prisma Schema & Client Generation ---');
  
  // 1. Validate Prisma schema syntax
  execSync('npx prisma validate', { stdio: 'inherit', shell: process.platform === 'win32' ? 'cmd.exe' : '/bin/sh' });
  console.log('✅ Prisma schema validation passed.');

  // 2. Validate Prisma client reflection
  const models = [
    'user',
    'teamMember',
    'session',
    'event',
    'eventRoom',
    'coordinatorAssignment',
    'team',
    'round',
    'caseDocument',
    'teamSubmission',
    'uploadAttempt',
    'submissionVersion',
    'judgeAssignment',
    'judgeTeamAssignment',
    'scoringRuleVersion',
    'evaluationCriterion',
    'evaluation',
    'evaluationRevision',
    'evaluationCriterionScore',
    'resultPublication',
    'auditLog',
    'auditChainHead',
    'activityFlag',
    'securityRateLimit',
    'backupQuiescenceLease',
    'roundQualificationPolicy',
    'roundQualificationDecision',
    'teamQualificationRecord',
    'announcement',
    'scoreDiscrepancyReview',
    'activityIncidentReview',
    'participantLoginVerification',
  ];

  for (const model of models) {
    if (!(model in prisma)) {
      throw new Error(`Prisma Client is missing model delegate: ${model}`);
    }
  }
  console.log(`✅ All ${models.length} Prisma models exist in Prisma Client.`);
  await prisma.$disconnect();
  console.log('🎉 SCHEMA VERIFICATION COMPLETED SUCCESSFULLY!');
}

verifySchema().catch((e) => {
  console.error('❌ Schema verification failed:', e);
  process.exit(1);
});
