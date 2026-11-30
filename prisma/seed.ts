import { PrismaClient, Role, RoundStatus, CriterionAggregationType, JudgeAggregationType, JudgeAssignmentStatus } from '@prisma/client';
import crypto from 'crypto';
import { CredentialService } from '../src/server/auth/credentials';

const prisma = new PrismaClient();

async function main() {
  console.log('Seeding Commercium database with baseline fixtures...');

  // 1. Ensure AuditChainHead singleton (id = 1) exists
  await prisma.$executeRaw`
    INSERT INTO "AuditChainHead" (id, "currentHeadHash", "sequenceNumber", "updatedAtUtc")
    VALUES (1, '0000000000000000000000000000000000000000000000000000000000000000', 0, CURRENT_TIMESTAMP)
    ON CONFLICT (id) DO NOTHING;
  `;

  // 2. Seed Users
  const defaultHash = await CredentialService.hashPassword('Password123!');

  const admin = await prisma.user.upsert({
    where: { username: 'admin@commercium.io' },
    update: { passwordHash: defaultHash, isActive: true },
    create: {
      username: 'admin@commercium.io',
      fullName: 'System Administrator',
      role: Role.ADMIN,
      passwordHash: defaultHash,
      isActive: true,
    },
  });

  const coord1 = await prisma.user.upsert({
    where: { username: 'coord1@commercium.io' },
    update: { passwordHash: defaultHash, isActive: true },
    create: {
      username: 'coord1@commercium.io',
      fullName: 'Elena Rostova (Lead Coordinator)',
      role: Role.COORDINATOR,
      passwordHash: defaultHash,
      isActive: true,
    },
  });

  const coord2 = await prisma.user.upsert({
    where: { username: 'coord2@commercium.io' },
    update: { passwordHash: defaultHash, isActive: true },
    create: {
      username: 'coord2@commercium.io',
      fullName: 'Marcus Vance (Room Coordinator)',
      role: Role.COORDINATOR,
      passwordHash: defaultHash,
      isActive: true,
    },
  });

  const judges: any[] = [];
  for (let i = 1; i <= 5; i++) {
    const judge = await prisma.user.upsert({
      where: { username: `judge${i}@commercium.io` },
      update: { passwordHash: defaultHash, isActive: true },
      create: {
        username: `judge${i}@commercium.io`,
        fullName: `Dr. Evaluation Judge ${i}`,
        role: Role.JUDGE,
        passwordHash: defaultHash,
        isActive: true,
      },
    });
    judges.push(judge);
  }

  // 3. Seed Event
  const now = new Date();
  const event = await prisma.event.upsert({
    where: { id: 'seed-event-commercium-2026' },
    update: {},
    create: {
      id: 'seed-event-commercium-2026',
      name: 'Commercium Grand Innovation Cup 2026',
      description: 'Annual competitive collegiate hackathon with blind multi-judge evaluation.',
      startDateUtc: new Date(now.getTime() - 86400000), // Started yesterday
      endDateUtc: new Date(now.getTime() + 86400000 * 3), // Ends in 3 days
    },
  });

  // 4. Seed Rooms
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

  // 5. Assign Coordinators (Maximum 2 per room enforced by database trigger)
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

  // 6. Seed Round as DRAFT first (DB trigger freezes criteria/scoring rules once RELEASED)
  const round1 = await prisma.round.upsert({
    where: { roomId_roundNumber: { roomId: roomAlpha.id, roundNumber: 1 } },
    update: {},
    create: {
      roomId: roomAlpha.id,
      roundNumber: 1,
      title: 'Round 1: Preliminary Architecture & Design Deck',
      description: 'Upload system architecture diagrams and financial feasibility report (PDF or OOXML).',
      status: RoundStatus.DRAFT,
      scheduledReleaseUtc: new Date(now.getTime() - 3600000 * 2), // Released 2h ago
      deadlineUtc: new Date(now.getTime() + 3600000 * 4), // Closes in 4h
      gracePeriodSeconds: 120, // 2 minutes grace
      allowLateSubmissions: true,
      maxFileSizeBytes: BigInt(52428800), // 50 MB
      allowedMimeTypes: ['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    },
  });

  // 7. Seed Scoring Rule Version & Criteria
  const existingRule = await prisma.scoringRuleVersion.findUnique({
    where: { roundId_versionNumber: { roundId: round1.id, versionNumber: 1 } },
  });

  if (!existingRule && round1.status === RoundStatus.DRAFT) {
    const scoringRule = await prisma.scoringRuleVersion.create({
      data: {
        roundId: round1.id,
        versionNumber: 1,
        criterionAggregation: CriterionAggregationType.WEIGHTED_AVERAGE,
        judgeAggregation: JudgeAggregationType.TRIMMED_MEAN,
        roundingDecimals: 2,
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
  }

  if (round1.status === RoundStatus.DRAFT) {
    await prisma.round.update({
      where: { id: round1.id },
      data: { status: RoundStatus.RELEASED },
    });
  }

  // 8. Seed Teams and Members
  const teamNames = ['Quantum Ledger', 'Nexus Protocol', 'Apex Arbitrage', 'Cyber Citadel'];
  for (let i = 0; i < teamNames.length; i++) {
    const tName = teamNames[i];
    const teamCode = `TEAM-A0${i + 1}`;

    const team = await prisma.team.upsert({
      where: { teamCode },
      update: {},
      create: {
        roomId: roomAlpha.id,
        teamCode,
        teamName: tName,
        institution: 'Institute of Advanced Technology',
      },
    });

    // Create participant user
    const pUser = await prisma.user.upsert({
      where: { username: `lead_${teamCode.toLowerCase()}@commercium.io` },
      update: { passwordHash: defaultHash, isActive: true },
      create: {
        username: `lead_${teamCode.toLowerCase()}@commercium.io`,
        fullName: `${tName} Team Lead`,
        role: Role.PARTICIPANT,
        passwordHash: defaultHash,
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

    if (i === 0) {
      const team1User = await prisma.user.upsert({
        where: { username: 'team1@commercium.io' },
        update: { passwordHash: defaultHash, isActive: true },
        create: {
          username: 'team1@commercium.io',
          fullName: `${tName} Participant`,
          role: Role.PARTICIPANT,
          passwordHash: defaultHash,
          isActive: true,
        },
      });

      await prisma.teamMember.upsert({
        where: { userId: team1User.id },
        update: {},
        create: {
          teamId: team.id,
          userId: team1User.id,
          roleInTeam: 'MEMBER',
        },
      });
    }

    // Seed TeamSubmission row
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

  // 9. Seed Judge Assignments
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

    // Assign to teams
    const allTeams = await prisma.team.findMany({ where: { roomId: roomAlpha.id } });
    for (const team of allTeams) {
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

  console.log('✅ Baseline seed completed successfully!');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
