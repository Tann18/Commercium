import { Role } from '@prisma/client';
import { prisma } from '@/server/db/client';
import type { SessionContext } from './types';
import { AuthDAL } from './auth';

export interface WorkspaceCriterion {
  id: string;
  name: string;
  maxMarks: number;
  weight: number;
}

export interface WorkspaceTeamItem {
  teamId: string;
  teamCode: string;
  assignmentStatus: 'ACTIVE' | 'RECUSED' | 'COMPLETED';
  recusalReason: string | null;
  hasSubmission: boolean;
  submissionVersionId: string | null;
  submissionFileName: string | null;
  submissionSizeBytes: string | null;
  evaluationId: string | null;
  evaluationStatus: 'NOT_STARTED' | 'DRAFT' | 'SUBMITTED' | 'FINALIZED' | 'REOPENED';
  scores: Record<string, number | ''>;
}

export interface JudgeWorkspaceData {
  judgeAssignmentId: string;
  roomId: string;
  roomName: string;
  roundId: string;
  roundNumber: number;
  roundTitle: string;
  criterionAggregation: 'SUM' | 'AVERAGE' | 'WEIGHTED_AVERAGE';
  criteria: WorkspaceCriterion[];
  teams: WorkspaceTeamItem[];
}

export async function loadJudgeWorkspace(
  ctx: SessionContext
): Promise<JudgeWorkspaceData | null> {
  AuthDAL.requireRole(ctx, [Role.JUDGE, Role.ADMIN]);

  const assignment = await prisma.judgeAssignment.findFirst({
    where: ctx.user.role === Role.ADMIN ? undefined : { judgeId: ctx.user.id },
    orderBy: { round: { roundNumber: 'asc' } },
    include: {
      round: {
        include: {
          room: { select: { id: true, name: true } },
        },
      },
      teamAssignments: {
        include: {
          team: {
            select: {
              id: true,
              teamCode: true,
            },
          },
        },
        orderBy: {
          team: { teamCode: 'asc' },
        },
      },
    },
  });

  if (!assignment) {
    return null;
  }

  const round = assignment.round;
  const activeRule = await prisma.scoringRuleVersion.findFirst({
    where: { roundId: round.id, isActive: true },
    include: {
      criteria: {
        orderBy: { orderIndex: 'asc' },
        select: {
          id: true,
          name: true,
          maxMarks: true,
          weight: true,
        },
      },
    },
  });

  const criteria: WorkspaceCriterion[] = (activeRule?.criteria || []).map((c) => ({
    id: c.id,
    name: c.name,
    maxMarks: Number(c.maxMarks),
    weight: Number(c.weight),
  }));

  const teams: WorkspaceTeamItem[] = [];
  for (const ta of assignment.teamAssignments) {
    const teamSub = await prisma.teamSubmission.findUnique({
      where: {
        roundId_teamId: {
          roundId: round.id,
          teamId: ta.team.id,
        },
      },
      include: {
        currentVersion: {
          select: {
            id: true,
            fileName: true,
            fileSizeBytes: true,
          },
        },
      },
    });

    const currentVer = teamSub?.currentVersion || null;
    const evaluation = currentVer
      ? await prisma.evaluation.findUnique({
          where: {
            submissionVersionId_judgeId: {
              submissionVersionId: currentVer.id,
              judgeId: assignment.judgeId,
            },
          },
          include: {
            criterionScores: {
              select: {
                criterionId: true,
                scoreAwarded: true,
              },
            },
          },
        })
      : null;

    const scores: Record<string, number | ''> = {};
    for (const c of criteria) {
      scores[c.id] = '';
    }
    if (evaluation?.criterionScores) {
      for (const cs of evaluation.criterionScores) {
        scores[cs.criterionId] = Number(cs.scoreAwarded);
      }
    }

    teams.push({
      teamId: ta.team.id,
      teamCode: ta.team.teamCode,
      assignmentStatus: ta.status as 'ACTIVE' | 'RECUSED' | 'COMPLETED',
      recusalReason: ta.recusalReason,
      hasSubmission: Boolean(currentVer),
      submissionVersionId: currentVer?.id || null,
      submissionFileName: currentVer?.fileName || null,
      submissionSizeBytes: currentVer
        ? `${Math.max(0.1, Number(currentVer.fileSizeBytes) / (1024 * 1024)).toFixed(2)} MB`
        : null,
      evaluationId: evaluation?.id || null,
      evaluationStatus: evaluation ? (evaluation.status as any) : 'NOT_STARTED',
      scores,
    });
  }

  return {
    judgeAssignmentId: assignment.id,
    roomId: round.room.id,
    roomName: round.room.name,
    roundId: round.id,
    roundNumber: round.roundNumber,
    roundTitle: round.title,
    criterionAggregation:
      (activeRule?.criterionAggregation as 'SUM' | 'AVERAGE' | 'WEIGHTED_AVERAGE') || 'SUM',
    criteria,
    teams,
  };
}
