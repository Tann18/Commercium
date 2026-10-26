import {
  PrismaClient,
  Role,
  RoundStatus,
  CriterionAggregationType,
  JudgeAggregationType,
  JudgeAssignmentStatus,
  UploadAttemptStatus,
  SubmissionVersionStatus,
  EvaluationStatus,
  AnnouncementStatus,
  IncidentReviewStatus,
} from '@prisma/client';
import { S3StorageDriver } from '../src/server/storage/s3-driver';
import { CredentialService } from '../src/server/auth/credentials';
import { validateTestDatabaseUrl, verifyLiveDatabaseConnection } from '../src/server/db/test-db-guard';

export async function seedE2EFixtures(dbUrl?: string) {
  const targetUrl = dbUrl || process.env.DATABASE_URL || process.env.TEST_DATABASE_URL;
  const validated = validateTestDatabaseUrl(targetUrl);

  const prisma = new PrismaClient({
    datasources: { db: { url: validated.connectionUrl } },
  });

  console.log(`Seeding E2E deterministic fixtures into approved database: ${validated.databaseName}...`);

  try {
    await verifyLiveDatabaseConnection(prisma, validated.databaseName);

    // 1. AuditChainHead singleton
    await prisma.$executeRaw`
      INSERT INTO "AuditChainHead" (id, "currentHeadHash", "sequenceNumber", "updatedAtUtc")
      VALUES (1, '0000000000000000000000000000000000000000000000000000000000000000', 0, CURRENT_TIMESTAMP)
      ON CONFLICT (id) DO NOTHING;
    `;

    // 2. Password Hash for 'Password123!'
    const passwordHash = await CredentialService.hashPassword('Password123!');

    // 3. Admin User
    const admin = await prisma.user.upsert({
      where: { username: 'admin@commercium.io' },
      update: { passwordHash, isActive: true },
      create: {
        username: 'admin@commercium.io',
        fullName: 'Chief Competition Administrator',
        role: Role.ADMIN,
        passwordHash,
        isActive: true,
      },
    });

    // 4. Coordinators
    const coord1 = await prisma.user.upsert({
      where: { username: 'coord1@commercium.io' },
      update: { passwordHash, isActive: true },
      create: {
        username: 'coord1@commercium.io',
        fullName: 'Elena Rostova (Lead Coordinator)',
        role: Role.COORDINATOR,
        passwordHash,
        isActive: true,
      },
    });

    const coord2 = await prisma.user.upsert({
      where: { username: 'coord2@commercium.io' },
      update: { passwordHash, isActive: true },
      create: {
        username: 'coord2@commercium.io',
        fullName: 'Marcus Vance (Room Coordinator)',
        role: Role.COORDINATOR,
        passwordHash,
        isActive: true,
      },
    });

    const coord3 = await prisma.user.upsert({
      where: { username: 'coord3@commercium.io' },
      update: { passwordHash, isActive: true },
      create: {
        username: 'coord3@commercium.io',
        fullName: 'Sophia Lin (Beta Coordinator)',
        role: Role.COORDINATOR,
        passwordHash,
        isActive: true,
      },
    });

    const coord4 = await prisma.user.upsert({
      where: { username: 'coord4@commercium.io' },
      update: { passwordHash, isActive: true },
      create: {
        username: 'coord4@commercium.io',
        fullName: 'David Okafor (Beta Coordinator)',
        role: Role.COORDINATOR,
        passwordHash,
        isActive: true,
      },
    });

    // 5. Judges
    const judges: any[] = [];
    for (let i = 1; i <= 5; i++) {
      const judge = await prisma.user.upsert({
        where: { username: `judge${i}@commercium.io` },
        update: { passwordHash, isActive: true },
        create: {
          username: `judge${i}@commercium.io`,
          fullName: `Dr. Evaluation Judge ${i}`,
          role: Role.JUDGE,
          passwordHash,
          isActive: true,
        },
      });
      judges.push(judge);
    }

    // 6. Event
    const now = new Date();
    const event = await prisma.event.upsert({
      where: { id: 'seed-event-commercium-2026' },
      update: {},
      create: {
        id: 'seed-event-commercium-2026',
        name: 'Commercium Grand Innovation Cup 2026',
        description: 'Annual collegiate hackathon with blind multi-judge evaluation and multi-round advancement.',
        startDateUtc: new Date(now.getTime() - 86400000),
        endDateUtc: new Date(now.getTime() + 86400000 * 3),
      },
    });

    // 7. Event Rooms
    const roomAlpha = await prisma.eventRoom.upsert({
      where: { eventId_name: { eventId: event.id, name: 'Chamber Alpha (FinTech)' } },
      update: {},
      create: {
        eventId: event.id,
        name: 'Chamber Alpha (FinTech)',
      },
    });

    const roomBeta = await prisma.eventRoom.upsert({
      where: { eventId_name: { eventId: event.id, name: 'Chamber Beta (AI/ML Systems)' } },
      update: {},
      create: {
        eventId: event.id,
        name: 'Chamber Beta (AI/ML Systems)',
      },
    });

    // 8. Assign Coordinators (Exactly 2 coordinators per room required by trg_room_activation)
    await prisma.coordinatorAssignment.upsert({
      where: { roomId_userId: { roomId: roomAlpha.id, userId: coord1.id } },
      update: {},
      create: { roomId: roomAlpha.id, userId: coord1.id },
    });
    await prisma.coordinatorAssignment.upsert({
      where: { roomId_userId: { roomId: roomAlpha.id, userId: coord2.id } },
      update: {},
      create: { roomId: roomAlpha.id, userId: coord2.id },
    });

    await prisma.coordinatorAssignment.upsert({
      where: { roomId_userId: { roomId: roomBeta.id, userId: coord3.id } },
      update: {},
      create: { roomId: roomBeta.id, userId: coord3.id },
    });
    await prisma.coordinatorAssignment.upsert({
      where: { roomId_userId: { roomId: roomBeta.id, userId: coord4.id } },
      update: {},
      create: { roomId: roomBeta.id, userId: coord4.id },
    });

    // Activate rooms
    await prisma.eventRoom.update({
      where: { id: roomAlpha.id },
      data: { isActive: true },
    });
    await prisma.eventRoom.update({
      where: { id: roomBeta.id },
      data: { isActive: true },
    });

    // 9. Rounds in Room Alpha
    // Round 1 (Active/Released)
    const round1 = await prisma.round.upsert({
      where: { roomId_roundNumber: { roomId: roomAlpha.id, roundNumber: 1 } },
      update: {
        status: RoundStatus.RELEASED,
        monitoringEnabled: true,
        monitoringThreshold: 3,
      },
      create: {
        roomId: roomAlpha.id,
        roundNumber: 1,
        title: 'Round 1: Preliminary Architecture & Design Deck',
        description: 'Upload system architecture diagrams and financial feasibility report (PDF).',
        status: RoundStatus.RELEASED,
        scheduledReleaseUtc: new Date(now.getTime() - 3600000 * 2), // Released 2h ago
        deadlineUtc: new Date(now.getTime() + 3600000 * 4), // Closes in 4h
        gracePeriodSeconds: 120,
        allowLateSubmissions: true,
        maxFileSizeBytes: BigInt(52428800), // 50MB
        allowedMimeTypes: ['application/pdf'],
        monitoringEnabled: true,
        monitoringThreshold: 3,
      },
    });

    // Round 2 (Destination Round: DRAFT)
    const round2 = await prisma.round.upsert({
      where: { roomId_roundNumber: { roomId: roomAlpha.id, roundNumber: 2 } },
      update: {},
      create: {
        roomId: roomAlpha.id,
        roundNumber: 2,
        title: 'Round 2: Semi-Finals Live Prototype',
        description: 'Live interactive prototype demonstration and stress tests.',
        status: RoundStatus.DRAFT,
        scheduledReleaseUtc: new Date(now.getTime() + 86400000),
        deadlineUtc: new Date(now.getTime() + 86400000 * 2),
        gracePeriodSeconds: 120,
        allowLateSubmissions: false,
        maxFileSizeBytes: BigInt(52428800),
        allowedMimeTypes: ['application/pdf'],
        monitoringEnabled: true,
        monitoringThreshold: 3,
      },
    });

    // 10. Scoring Rules & Rubric Criteria on Round 1
    // Transition round1 temporarily to DRAFT if needed by immutability trigger
    let scoringRule = await prisma.scoringRuleVersion.findFirst({
      where: { roundId: round1.id, versionNumber: 1 },
    });
    if (!scoringRule) {
      await prisma.round.update({
        where: { id: round1.id },
        data: { status: RoundStatus.DRAFT },
      });

      scoringRule = await prisma.scoringRuleVersion.create({
        data: {
          roundId: round1.id,
          versionNumber: 1,
          criterionAggregation: CriterionAggregationType.WEIGHTED_AVERAGE,
          judgeAggregation: JudgeAggregationType.TRIMMED_MEAN,
          roundingDecimals: 2,
          requiredJudgeCount: 2,
          isActive: true,
        },
      });

      const criteriaData = [
        { name: 'Technical Depth & Architecture', maxMarks: 30, weight: 1.5, orderIndex: 1 },
        { name: 'Financial Model Viability', maxMarks: 25, weight: 1.25, orderIndex: 2 },
        { name: 'Security & Threat Modeling', maxMarks: 25, weight: 1.25, orderIndex: 3 },
        { name: 'Clarity & Presentation Quality', maxMarks: 20, weight: 1.0, orderIndex: 4 },
      ];

      for (const crit of criteriaData) {
        await prisma.evaluationCriterion.create({
          data: {
            scoringRuleVersionId: scoringRule.id,
            name: crit.name,
            maxMarks: crit.maxMarks,
            weight: crit.weight,
            orderIndex: crit.orderIndex,
          },
        });
      }

      await prisma.round.update({
        where: { id: round1.id },
        data: { status: RoundStatus.RELEASED },
      });
    }

    // 11. Qualification Policy on Round 1 (Top 2 Advance to Round 2)
    await prisma.roundQualificationPolicy.upsert({
      where: { roundId: round1.id },
      update: {
        policyType: 'TOP_N',
        topN: 2,
        cutoffTiePolicy: 'TIE_BREAKER_STRICT',
        destinationRoundId: round2.id,
      },
      create: {
        roundId: round1.id,
        policyType: 'TOP_N',
        topN: 2,
        cutoffTiePolicy: 'TIE_BREAKER_STRICT',
        destinationRoundId: round2.id,
      },
    });

    // 12. Released Case Document for Round 1
    const dummyPdfContent = Buffer.from(
      '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/MediaBox[0 0 612 792]/Parent 2 0 R/Resources<<>>>>endobj\nxref\n0 4\n0000000000 65535 f\n0000000009 00000 n\n0000000052 00000 n\n0000000102 00000 n\ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n178\n%%EOF\n'
    );

    const caseDoc = await prisma.caseDocument.upsert({
      where: { id: 'seed-case-round-1' },
      update: {
        title: 'FinTech Case Brief & Architectural Specs',
        releasedAtUtc: new Date(now.getTime() - 3600000 * 2),
      },
      create: {
        id: 'seed-case-round-1',
        roundId: round1.id,
        title: 'FinTech Case Brief & Architectural Specs',
        fileSizeBytes: BigInt(dummyPdfContent.length),
        objectKey: 'cases/seed-case-round-1.pdf',
        checksumSha256: '9f83377d612f00d8d052a5c4d6f0eb5e8876c12c5b3c5a6c8e3f8902a7b822d3',
        scheduledReleaseUtc: new Date(now.getTime() - 3600000 * 2),
        releasedAtUtc: new Date(now.getTime() - 3600000 * 2),
      },
    });

    // Seed object into MinIO accepted bucket
    try {
      const storage = new S3StorageDriver();
      await storage.putObject(
        process.env.S3_ACCEPTED_BUCKET || 'commercium-accepted',
        'cases/seed-case-round-1.pdf',
        dummyPdfContent,
        'application/pdf'
      );
      console.log('  Uploaded seed case document into MinIO storage bucket.');
    } catch (e: any) {
      console.warn('  MinIO upload note (may be offline or mocked):', e.message);
    }

    const teamSpecs = [
      { code: 'TEAM-A01', name: 'Quantum Ledger', leadEmail: 'lead_team-a01@commercium.io' },
      { code: 'TEAM-A02', name: 'Nexus Protocol', leadEmail: 'lead_team-a02@commercium.io' },
      { code: 'TEAM-A03', name: 'Apex Arbitrage', leadEmail: 'lead_team-a03@commercium.io' },
      { code: 'TEAM-A04', name: 'Cyber Citadel', leadEmail: 'lead_team-a04@commercium.io' },
    ];

    const extraTeamsTarget = parseInt(process.env.SEED_TEAMS_COUNT || '4', 10);
    for (let i = 5; i <= extraTeamsTarget; i++) {
      const code = `TEAM-A${i.toString().padStart(2, '0')}`;
      teamSpecs.push({
        code,
        name: `Team Alpha ${i}`,
        leadEmail: `lead_team-a${i.toString().padStart(2, '0')}@commercium.io`,
      });
    }

    const seededTeams: Record<string, any> = {};

    for (const spec of teamSpecs) {
      const team = await prisma.team.upsert({
        where: { teamCode: spec.code },
        update: {},
        create: {
          roomId: roomAlpha.id,
          teamCode: spec.code,
          teamName: spec.name,
          institution: 'Institute of Advanced Technology',
        },
      });
      seededTeams[spec.code] = team;

      const pUser = await prisma.user.upsert({
        where: { username: spec.leadEmail },
        update: { passwordHash, isActive: true },
        create: {
          username: spec.leadEmail,
          fullName: `${spec.name} Lead`,
          role: Role.PARTICIPANT,
          passwordHash,
          isActive: true,
        },
      });

      await prisma.teamMember.upsert({
        where: { userId: pUser.id },
        update: {},
        create: {
          teamId: team.id,
          userId: pUser.id,
          roleInTeam: 'LEADER',
        },
      });

      await prisma.teamSubmission.upsert({
        where: { roundId_teamId: { roundId: round1.id, teamId: team.id } },
        update: {},
        create: {
          roomId: roomAlpha.id,
          roundId: round1.id,
          teamId: team.id,
        },
      });
    }

    // Team in Room Beta (for cross-room isolation tests)
    const betaTeam = await prisma.team.upsert({
      where: { teamCode: 'TEAM-B01' },
      update: {},
      create: {
        roomId: roomBeta.id,
        teamCode: 'TEAM-B01',
        teamName: 'Hyperion Neural Net',
        institution: 'Polytechnic Institute',
      },
    });

    const betaLead = await prisma.user.upsert({
      where: { username: 'lead_team-b01@commercium.io' },
      update: { passwordHash, isActive: true },
      create: {
        username: 'lead_team-b01@commercium.io',
        fullName: 'Hyperion Team Lead',
        role: Role.PARTICIPANT,
        passwordHash,
        isActive: true,
      },
    });

    await prisma.teamMember.upsert({
      where: { userId: betaLead.id },
      update: {},
      create: {
        teamId: betaTeam.id,
        userId: betaLead.id,
        roleInTeam: 'LEADER',
      },
    });

    // 14. Judge Assignments in Room Alpha
    for (const judge of judges) {
      const ja = await prisma.judgeAssignment.upsert({
        where: { roundId_judgeId: { roundId: round1.id, judgeId: judge.id } },
        update: {},
        create: {
          roomId: roomAlpha.id,
          roundId: round1.id,
          judgeId: judge.id,
        },
      });

      for (const spec of teamSpecs) {
        const team = seededTeams[spec.code];
        await prisma.judgeTeamAssignment.upsert({
          where: { judgeAssignmentId_teamId: { judgeAssignmentId: ja.id, teamId: team.id } },
          update: {},
          create: {
            roomId: roomAlpha.id,
            judgeAssignmentId: ja.id,
            teamId: team.id,
            status: JudgeAssignmentStatus.ACTIVE,
          },
        });
      }
    }

    // 15. Seed an existing accepted submission & evaluations for TEAM-A02 (Nexus Protocol)
    // to provide live data for Discrepancy Analytics and Results Dashboard
    const teamA02 = seededTeams['TEAM-A02'];
    const teamSubA02 = await prisma.teamSubmission.findUnique({
      where: { roundId_teamId: { roundId: round1.id, teamId: teamA02.id } },
    });

    if (teamSubA02) {
      const existingVer = await prisma.submissionVersion.findFirst({
        where: { submissionId: teamSubA02.id },
      });

      if (!existingVer) {
        const attempt = await prisma.uploadAttempt.create({
          data: {
            submissionId: teamSubA02.id,
            quarantineKey: 'quarantine/nexus_v1.pdf',
            expectedMimeType: 'application/pdf',
            maxBytes: BigInt(52428800),
            clientIp: '127.0.0.1',
            status: UploadAttemptStatus.FINALIZED,
            expiresAtUtc: new Date(now.getTime() + 3600000),
            verifiedChecksumSha256: '9f83377d612f00d8d052a5c4d6f0eb5e8876c12c5b3c5a6c8e3f8902a7b822d3',
            verifiedSizeBytes: BigInt(dummyPdfContent.length),
          },
        });

        const subVersion = await prisma.submissionVersion.create({
          data: {
            submissionId: teamSubA02.id,
            versionNumber: 1,
            uploadAttemptId: attempt.id,
            acceptedObjectKey: 'accepted/nexus_v1.pdf',
            acceptedVersionId: 'v1-nexus-version-id',
            fileName: 'Nexus_Architecture_Deck_v1.pdf',
            fileSizeBytes: BigInt(dummyPdfContent.length),
            mimeType: 'application/pdf',
            checksumSha256: '9f83377d612f00d8d052a5c4d6f0eb5e8876c12c5b3c5a6c8e3f8902a7b822d3',
            status: SubmissionVersionStatus.ACCEPTED,
            timelinessStatus: SubmissionVersionStatus.ACCEPTED,
            submittedAtUtc: new Date(now.getTime() - 3600000),
          },
        });

        await prisma.teamSubmission.update({
          where: { id: teamSubA02.id },
          data: { currentVersionId: subVersion.id },
        });

        // Seed two evaluations for TEAM-A02: Judge 2 (high score) and Judge 3 (low score, creating a discrepancy!)
        const criteria = await prisma.evaluationCriterion.findMany({
          where: { scoringRuleVersionId: scoringRule.id },
          orderBy: { orderIndex: 'asc' },
        });

        // Evaluation by Judge 2 (created in DRAFT, criterion scores inserted, then finalized)
        const evalJudge2 = await prisma.evaluation.create({
          data: {
            submissionVersionId: subVersion.id,
            judgeId: judges[1].id, // judge2
            scoringRuleVersionId: scoringRule.id,
            status: EvaluationStatus.DRAFT,
            judgeFeedback: 'Exceptional architectural rigor and highly feasible financial projections.',
            totalScore: 92,
          },
        });

        for (const crit of criteria) {
          const awarded = Math.round(Number(crit.maxMarks) * 0.92);
          await prisma.evaluationCriterionScore.create({
            data: {
              evaluationId: evalJudge2.id,
              criterionId: crit.id,
              scoreAwarded: awarded,
              notes: `Criterion ${crit.name} fulfilled exceptionally.`,
            },
          });
        }

        await prisma.evaluation.update({
          where: { id: evalJudge2.id },
          data: {
            status: EvaluationStatus.FINALIZED,
            finalizedAtUtc: new Date(now.getTime() - 1700000),
          },
        });

        // Evaluation by Judge 3 (divergent lower score to provide discrepancy finding)
        const evalJudge3 = await prisma.evaluation.create({
          data: {
            submissionVersionId: subVersion.id,
            judgeId: judges[2].id, // judge3
            scoringRuleVersionId: scoringRule.id,
            status: EvaluationStatus.DRAFT,
            judgeFeedback: 'Concerns regarding threat modeling assumptions and missing API failover.',
            totalScore: 68,
          },
        });

        for (const crit of criteria) {
          const awarded = Math.round(Number(crit.maxMarks) * 0.68);
          await prisma.evaluationCriterionScore.create({
            data: {
              evaluationId: evalJudge3.id,
              criterionId: crit.id,
              scoreAwarded: awarded,
              notes: `Criterion ${crit.name} needs revision.`,
            },
          });
        }

        await prisma.evaluation.update({
          where: { id: evalJudge3.id },
          data: {
            status: EvaluationStatus.FINALIZED,
            finalizedAtUtc: new Date(now.getTime() - 1400000),
          },
        });
      }
    }

    // 16. Seed Activity Monitoring Telemetry for TEAM-A02 (Nexus Protocol)
    await prisma.activityFlag.create({
      data: {
        teamId: teamA02.id,
        roundId: round1.id,
        userId: null,
        eventType: 'VISIBILITY_HIDDEN',
        durationMs: 12000,
        clientTimestamp: new Date(now.getTime() - 600000),
        clientNonce: 'nonce-e2e-flag-01',
        metadata: { trigger: 'tab-switch' },
      },
    });

    await prisma.activityFlag.create({
      data: {
        teamId: teamA02.id,
        roundId: round1.id,
        userId: null,
        eventType: 'WINDOW_BLUR',
        durationMs: 8000,
        clientTimestamp: new Date(now.getTime() - 300000),
        clientNonce: 'nonce-e2e-flag-02',
        metadata: { trigger: 'blur' },
      },
    });

    // 17. Seed Announcements: One Global, One Scoped to Room Beta
    await prisma.announcement.upsert({
      where: { id: 'seed-announcement-welcome' },
      update: {},
      create: {
        id: 'seed-announcement-welcome',
        title: 'Welcome to Commercium Grand Innovation Cup 2026',
        body: 'Welcome participants and judges. Please verify your room assignments and review the published case documents.',
        status: AnnouncementStatus.PUBLISHED,
        authorUserId: admin.id,
        publishedByUserId: admin.id,
        publishedAtUtc: new Date(now.getTime() - 7200000),
      },
    });

    await prisma.announcement.upsert({
      where: { id: 'seed-announcement-beta-only' },
      update: {},
      create: {
        id: 'seed-announcement-beta-only',
        roomId: roomBeta.id,
        title: 'Chamber Beta AI Cluster Specification Notice',
        body: 'Participants in Chamber Beta must use CUDA 12.2 container images for ML benchmarks.',
        status: AnnouncementStatus.PUBLISHED,
        authorUserId: coord3.id,
        publishedByUserId: coord3.id,
        publishedAtUtc: new Date(now.getTime() - 3600000),
      },
    });

    console.log('✅ Deterministic E2E fixtures seeded successfully!');
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  seedE2EFixtures().catch((e) => {
    console.error('Failed to seed E2E fixtures:', e);
    process.exit(1);
  });
}
