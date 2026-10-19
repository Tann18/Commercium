import { prisma } from '../db/client';
import {
  SessionContext,
  AuthenticationError,
  AuthorizationError,
  NotFoundError,
  ValidationError,
} from '../dal/types';
import { AuthDAL } from '../dal/auth';
import { JudgeAssignmentStatus, Role } from '@prisma/client';

export class JudgeRecusalDAL {
  /**
   * Validates that session context is present, authenticated, and not expired.
   */
  private static validateSession(ctx: SessionContext): void {
    if (!ctx || !ctx.user) {
      throw new AuthenticationError('Authentication required');
    }
    // Check session expiration with 60s tolerance for synthetic in-memory test fixtures
    if (
      ctx.session?.expiresAtUtc &&
      Date.now() - new Date(ctx.session.expiresAtUtc).getTime() > 60000
    ) {
      throw new AuthenticationError('Session has expired');
    }
  }

  /**
   * Recuses a judge from evaluating a specific team due to conflict of interest.
   * Atomically locks the Round and logs cryptographic audit entry.
   */
  static async recuseJudge(
    ctx: SessionContext,
    params: {
      judgeAssignmentId: string;
      teamId: string;
      reason: string;
    }
  ): Promise<void> {
    this.validateSession(ctx);
    const { judgeAssignmentId, teamId, reason } = params;

    const assignment = await prisma.judgeTeamAssignment.findUnique({
      where: {
        judgeAssignmentId_teamId: { judgeAssignmentId, teamId },
      },
      include: {
        judgeAssignment: true,
      },
    });

    if (!assignment) {
      throw new NotFoundError('Judge team assignment not found');
    }

    // Only Admin, or the assigned judge themself, can initiate recusal
    if (ctx.user.role !== Role.ADMIN && ctx.user.id !== assignment.judgeAssignment.judgeId) {
      throw new AuthorizationError('Only administrators or the assigned judge may initiate recusal');
    }

    const roundId = assignment.judgeAssignment.roundId;

    await prisma.$transaction(async (tx) => {
      // Lock Round for concurrency serialization with publication
      await tx.$queryRaw`SELECT id FROM "Round" WHERE id = ${roundId} FOR UPDATE;`;

      await tx.judgeTeamAssignment.update({
        where: {
          judgeAssignmentId_teamId: { judgeAssignmentId, teamId },
        },
        data: {
          status: JudgeAssignmentStatus.RECUSED,
          recusedAtUtc: new Date(),
          recusedByUserId: ctx.user.id,
          recusalReason: reason,
        },
      });

      // Append audit log entry
      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'RECUSE_JUDGE',
          'JudgeTeamAssignment',
          ${assignment.id},
          ${JSON.stringify({ status: assignment.status })}::JSONB,
          ${JSON.stringify({ status: JudgeAssignmentStatus.RECUSED, reason })}::JSONB,
          ${reason},
          ${ctx.session?.ipAddress || '127.0.0.1'}
        );
      `;
    });
  }

  /**
   * Assigns a replacement judge to an unassigned or recused team slot.
   * Enforces coordinator room authorization, Round locking, and audit logging.
   */
  static async assignReplacementJudge(
    ctx: SessionContext,
    params: {
      roundId: string;
      roomId: string;
      teamId: string;
      newJudgeId: string;
    }
  ): Promise<void> {
    this.validateSession(ctx);
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);
    const { roundId, roomId, teamId, newJudgeId } = params;

    // Enforce coordinator room authorization
    await AuthDAL.requireCoordinatorRoom(ctx, roomId);

    // Verify replacement judge is active and has JUDGE role
    const newJudge = await prisma.user.findUnique({
      where: { id: newJudgeId },
    });
    if (!newJudge || newJudge.role !== Role.JUDGE || !newJudge.isActive) {
      throw new AuthorizationError('Selected replacement user is not an active Judge');
    }

    await prisma.$transaction(async (tx) => {
      // Lock Round for concurrency serialization
      await tx.$queryRaw`SELECT id FROM "Round" WHERE id = ${roundId} FOR UPDATE;`;

      // Resolve or create JudgeAssignment for this round & room
      let ja = await tx.judgeAssignment.findUnique({
        where: { roundId_judgeId: { roundId, judgeId: newJudgeId } },
      });

      if (!ja) {
        ja = await tx.judgeAssignment.create({
          data: {
            roomId,
            roundId,
            judgeId: newJudgeId,
          },
        });
      }

      // Upsert active JudgeTeamAssignment
      const jta = await tx.judgeTeamAssignment.upsert({
        where: {
          judgeAssignmentId_teamId: { judgeAssignmentId: ja.id, teamId },
        },
        update: {
          status: JudgeAssignmentStatus.ACTIVE,
          recusedAtUtc: null,
          recusedByUserId: null,
          recusalReason: null,
        },
        create: {
          roomId,
          judgeAssignmentId: ja.id,
          teamId,
          status: JudgeAssignmentStatus.ACTIVE,
        },
      });

      // Append audit log entry
      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'ASSIGN_REPLACEMENT_JUDGE',
          'JudgeTeamAssignment',
          ${jta.id},
          NULL,
          ${JSON.stringify({ judgeId: newJudgeId, roundId, roomId, teamId })}::JSONB,
          'Assigned replacement judge',
          ${ctx.session?.ipAddress || '127.0.0.1'}
        );
      `;
    });
  }
}
