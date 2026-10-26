import { prisma } from '../db/client';
import { SessionContext, AuthorizationError, NotFoundError } from '../dal/types';
import { AuthDAL } from '../dal/auth';
import { ScoringEngine } from './engine';
import { PublicationResultSummary } from './types';
import { ResultPublicationStatus, Role } from '@prisma/client';

export class PublicationDAL {
  /**
   * Generates a new draft results publication with deterministic snapshot calculation.
   * Enforces coordinator room authorization, Round locking, and audit logging.
   */
  static async createDraftPublication(ctx: SessionContext, roundId: string): Promise<PublicationResultSummary> {
    // Only Admin or Coordinator can draft results
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    // Enforce coordinator room authorization if caller is coordinator
    const roundCheck = await prisma.round.findUnique({
      where: { id: roundId },
      select: { roomId: true },
    });
    if (!roundCheck) throw new NotFoundError('Round not found');
    await AuthDAL.requireCoordinatorRoom(ctx, roundCheck.roomId);

    // Atomically calculate snapshot, lock Round, and assign monotonic revision
    const { pub, snapshot } = await prisma.$transaction(async (tx) => {
      // Lock Round for concurrency serialization
      await tx.$queryRaw`SELECT id FROM "Round" WHERE id = ${roundId} FOR UPDATE;`;

      const snap = await ScoringEngine.calculateRoundSnapshot(roundId, tx);

      const nextRevResult = await tx.$queryRaw<Array<{ nextRev: number }>>`
        SELECT COALESCE(MAX("revisionNumber"), 0) + 1 AS "nextRev"
        FROM "ResultPublication"
        WHERE "roundId" = ${roundId};
      `;
      const revisionNumber = Number(nextRevResult[0]?.nextRev || 1);

      const created = await tx.resultPublication.create({
        data: {
          roundId,
          revisionNumber,
          status: ResultPublicationStatus.DRAFT,
          resultsSnapshot: snap as any,
        },
      });

      // Append audit log entry
      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'CREATE_DRAFT_PUBLICATION',
          'ResultPublication',
          ${created.id},
          NULL,
          ${JSON.stringify({ status: ResultPublicationStatus.DRAFT, revisionNumber, roundId })}::JSONB,
          'Created draft results publication snapshot',
          ${ctx.session?.ipAddress || '127.0.0.1'}
        );
      `;

      return { pub: created, snapshot: snap };
    });

    return {
      publicationId: pub.id,
      roundId: pub.roundId,
      revisionNumber: pub.revisionNumber,
      status: pub.status,
      rankingsCount: snapshot.rankings.length,
    };
  }

  /**
   * Validates that the publication snapshot is strictly fresh:
   * 1. Does not contain scores from any judge who is currently RECUSED for that team.
   * 2. Matches the authoritative fresh calculation from the current database state
   *    (preventing stale publication if scores, evaluations, or assignments changed).
   */
  static async validatePublicationFreshness(roundId: string, snapshot: any, client?: any): Promise<void> {
    if (!snapshot || !Array.isArray(snapshot.rankings)) {
      throw new AuthorizationError('Invalid publication snapshot');
    }

    const db = client || prisma;

    // 1. Recusal Exclusion Check (DEF-03)
    const recusedAssignments = await db.judgeTeamAssignment.findMany({
      where: {
        judgeAssignment: { roundId },
        status: 'RECUSED',
      },
      select: {
        teamId: true,
        judgeAssignment: {
          select: { judgeId: true },
        },
      },
    });

    if (recusedAssignments.length > 0) {
      for (const assignment of recusedAssignments) {
        const recusedJudgeId = assignment.judgeAssignment.judgeId;
        const recusedTeamId = assignment.teamId;

        const teamRanking = snapshot.rankings.find((r: any) => r.teamId === recusedTeamId);
        if (teamRanking && Array.isArray(teamRanking.judgeScores)) {
          const containsRecusedScore = teamRanking.judgeScores.some((j: any) => j.judgeId === recusedJudgeId);
          if (containsRecusedScore) {
            throw new AuthorizationError(
              `Publication contains stale results including recused judge ${recusedJudgeId} for team ${recusedTeamId}. A new draft publication must be created to recalculate results.`
            );
          }
        }
      }
    }

    // 2. Full Snapshot Freshness Comparison against current authoritative evaluation state
    const currentFreshSnapshot = await ScoringEngine.calculateRoundSnapshot(roundId, db);

    if (currentFreshSnapshot.rankings.length !== snapshot.rankings.length) {
      throw new AuthorizationError(
        'Publication contains stale results: team submissions or active versions have changed. A new draft publication must be created to recalculate results.'
      );
    }

    const snapRankingsMap = new Map(snapshot.rankings.map((r: any) => [r.teamId, r]));

    for (const freshRank of currentFreshSnapshot.rankings) {
      const snapRank: any = snapRankingsMap.get(freshRank.teamId);
      if (!snapRank) {
        throw new AuthorizationError(
          'Publication contains stale results: team rankings mismatch. A new draft publication must be created to recalculate results.'
        );
      }

      if (
        snapRank.submissionVersionId !== freshRank.submissionVersionId ||
        snapRank.evaluationsCount !== freshRank.evaluationsCount ||
        snapRank.finalScore !== freshRank.finalScore ||
        snapRank.rank !== freshRank.rank
      ) {
        throw new AuthorizationError(
          `Publication contains stale results for team ${freshRank.teamCode}: scores or evaluations have changed since draft creation. A new draft publication must be created to recalculate results.`
        );
      }

      // Check each judge score
      const snapJudgeMap = new Map((snapRank.judgeScores || []).map((j: any) => [j.judgeId, j.score]));
      for (const freshJudge of freshRank.judgeScores) {
        const snapScore = snapJudgeMap.get(freshJudge.judgeId);
        if (snapScore === undefined || snapScore !== freshJudge.score) {
          throw new AuthorizationError(
            `Publication contains stale results: judge score mismatch for team ${freshRank.teamCode}. A new draft publication must be created to recalculate results.`
          );
        }
      }
    }

    // Quorum Staleness Check: snapshot must match current authoritative requiredJudgeCount
    if (currentFreshSnapshot.requiredJudgeCount !== snapshot.requiredJudgeCount) {
      throw new AuthorizationError(
        'Publication contains stale results: required judge quorum has changed. A new draft publication must be created to recalculate results.'
      );
    }

    // 3. Quorum Enforcement (PD-04): Check that every eligible submission has at least requiredJudgeCount completed evaluations
    const requiredJudgeCount = Math.max(
      Number(currentFreshSnapshot.requiredJudgeCount ?? 1),
      Number(snapshot.requiredJudgeCount ?? 1)
    );
    if (requiredJudgeCount > 0 && Array.isArray(snapshot.rankings) && snapshot.rankings.length > 0) {
      for (const rank of snapshot.rankings) {
        const evCount = Number(rank.evaluationsCount ?? 0);
        if (evCount < requiredJudgeCount) {
          throw new AuthorizationError(
            `Insufficient judge evaluations for publication: Team "${rank.teamCode}" has ${evCount} completed evaluation(s), but ${requiredJudgeCount} are required for round "${snapshot.roundTitle || roundId}". Publication blocked until required evaluations are submitted or replacement judges are assigned.`
          );
        }
      }
    }
  }

  /**
   * Verification Stage (Step 1 of dual-control publication workflow).
   * Atomically verifies freshness within serialized Round lock boundary.
   */
  static async verifyPublication(ctx: SessionContext, publicationId: string): Promise<PublicationResultSummary> {
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    return await prisma.$transaction(async (tx) => {
      const pub = await tx.resultPublication.findUnique({
        where: { id: publicationId },
      });
      if (!pub) throw new NotFoundError('Publication not found');

      // Lock Round for concurrency serialization
      await tx.$queryRaw`SELECT id FROM "Round" WHERE id = ${pub.roundId} FOR UPDATE;`;

      // Lock ResultPublication row
      await tx.$queryRaw`SELECT id FROM "ResultPublication" WHERE id = ${publicationId} FOR UPDATE;`;

      if (pub.status !== ResultPublicationStatus.DRAFT) {
        throw new AuthorizationError(`Cannot verify publication in ${pub.status} status`);
      }

      // Enforce coordinator room authorization
      const round = await tx.round.findUniqueOrThrow({
        where: { id: pub.roundId },
        select: { roomId: true },
      });
      await AuthDAL.requireCoordinatorRoom(ctx, round.roomId);

      // Enforce complete freshness inside concurrency boundary
      await this.validatePublicationFreshness(pub.roundId, pub.resultsSnapshot, tx);

      const verified = await tx.resultPublication.update({
        where: { id: publicationId },
        data: {
          status: ResultPublicationStatus.VERIFIED,
          verifiedByUserId: ctx.user.id,
          verifiedAtUtc: new Date(),
        },
      });

      // Append audit log entry
      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'VERIFY_PUBLICATION',
          'ResultPublication',
          ${publicationId},
          ${JSON.stringify({ status: pub.status })}::JSONB,
          ${JSON.stringify({ status: ResultPublicationStatus.VERIFIED, verifiedBy: ctx.user.id })}::JSONB,
          'Publication verified by coordinator or admin',
          ${ctx.session?.ipAddress || '127.0.0.1'}
        );
      `;

      return {
        publicationId: verified.id,
        roundId: verified.roundId,
        revisionNumber: verified.revisionNumber,
        status: verified.status,
        verifiedBy: ctx.user.fullName,
        verifiedAtUtc: verified.verifiedAtUtc,
        rankingsCount: (verified.resultsSnapshot as any)?.rankings?.length || 0,
      };
    });
  }

  /**
   * Publication Stage (Step 2: Dual-Control Separation of Duties).
   * Enforces that the publishing administrator must be a distinct user from the verifier.
   * Atomically locks Round and ResultPublication to guarantee freshness and prevent race conditions.
   */
  static async publishResults(ctx: SessionContext, publicationId: string): Promise<PublicationResultSummary> {
    // Only Admin may perform final publication
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    return await prisma.$transaction(async (tx) => {
      const pub = await tx.resultPublication.findUnique({
        where: { id: publicationId },
      });
      if (!pub) throw new NotFoundError('Publication not found');

      // Lock Round for concurrency serialization
      await tx.$queryRaw`SELECT id FROM "Round" WHERE id = ${pub.roundId} FOR UPDATE;`;

      // Lock ResultPublication row
      await tx.$queryRaw`SELECT id FROM "ResultPublication" WHERE id = ${publicationId} FOR UPDATE;`;

      // Reload pub within lock
      const lockedPub = await tx.resultPublication.findUniqueOrThrow({
        where: { id: publicationId },
      });

      // Deterministic idempotency handling
      if (lockedPub.status === ResultPublicationStatus.PUBLISHED) {
        if (lockedPub.publishedByUserId === ctx.user.id) {
          return {
            publicationId: lockedPub.id,
            roundId: lockedPub.roundId,
            revisionNumber: lockedPub.revisionNumber,
            status: lockedPub.status,
            verifiedBy: lockedPub.verifiedByUserId || undefined,
            verifiedAtUtc: lockedPub.verifiedAtUtc,
            publishedBy: ctx.user.fullName,
            publishedAtUtc: lockedPub.publishedAtUtc,
            rankingsCount: (lockedPub.resultsSnapshot as any)?.rankings?.length || 0,
          };
        }
        throw new AuthorizationError('Results are already published');
      }

      if (lockedPub.status !== ResultPublicationStatus.VERIFIED) {
        throw new AuthorizationError('Results must be in VERIFIED status before final publication');
      }

      // Explicit Separation of Duties validation
      if (lockedPub.verifiedByUserId === ctx.user.id) {
        throw new AuthorizationError(
          'Separation of Duties Violation: Publisher and Verifier must be distinct administrative principals'
        );
      }

      // Revalidate freshness inside the atomic concurrency boundary
      await this.validatePublicationFreshness(lockedPub.roundId, lockedPub.resultsSnapshot, tx);

      // Atomic promotion to PUBLISHED
      const published = await tx.resultPublication.update({
        where: { id: publicationId },
        data: {
          status: ResultPublicationStatus.PUBLISHED,
          publishedByUserId: ctx.user.id,
          publishedAtUtc: new Date(),
        },
      });

      // Append audit log entry
      const auditAction = lockedPub.revisionNumber > 1 ? 'CORRECT_PUBLISHED_RESULTS' : 'PUBLISH_RESULTS';
      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          ${auditAction},
          'ResultPublication',
          ${publicationId},
          ${JSON.stringify({ status: lockedPub.status, revisionNumber: lockedPub.revisionNumber })}::JSONB,
          ${JSON.stringify({ status: ResultPublicationStatus.PUBLISHED, revisionNumber: published.revisionNumber, publishedBy: ctx.user.id })}::JSONB,
          'Official results publication',
          ${ctx.session?.ipAddress || '127.0.0.1'}
        );
      `;

      return {
        publicationId: published.id,
        roundId: published.roundId,
        revisionNumber: published.revisionNumber,
        status: published.status,
        verifiedBy: lockedPub.verifiedByUserId || undefined,
        verifiedAtUtc: lockedPub.verifiedAtUtc,
        publishedBy: ctx.user.fullName,
        publishedAtUtc: published.publishedAtUtc,
        rankingsCount: (published.resultsSnapshot as any)?.rankings?.length || 0,
      };
    });
  }

  /**
   * Public Leaderboard Getter.
   * Enforces that a published results snapshot is only returned if it remains strictly valid.
   * If any evaluation in the round has been reopened or corrected after this publication was released,
   * the snapshot is marked stale and withheld from the public leaderboard until a new revision is published.
   */
  static async getPublishedLeaderboard(roundId: string) {
    const pub = await prisma.resultPublication.findFirst({
      where: {
        roundId,
        status: ResultPublicationStatus.PUBLISHED,
      },
      orderBy: { revisionNumber: 'desc' },
    });

    if (!pub) return null;

    // Check if the publication is stale due to reopened evaluations
    const pubTimestamp = pub.publishedAtUtc || pub.createdAtUtc;
    const staleOrReopenedEvaluation = await prisma.evaluation.findFirst({
      where: {
        submissionVersion: {
          submission: { roundId },
        },
        OR: [
          { status: 'REOPENED' },
          {
            reopenedAtUtc: {
              gt: pubTimestamp,
            },
          },
        ],
      },
      select: { id: true, status: true, reopenedAtUtc: true },
    });

    if (staleOrReopenedEvaluation) {
      // Outdated results: do not serve stale snapshot as current official results
      return null;
    }

    return pub.resultsSnapshot;
  }

  /**
   * Retrieves comprehensive publication status for a round.
   * Indicates whether results are published, verified, drafted, or outdated due to evaluation reopening.
   */
  static async getPublicationStatus(roundId: string) {
    const publications = await prisma.resultPublication.findMany({
      where: { roundId },
      orderBy: { revisionNumber: 'desc' },
    });

    const latestPublished = publications.find((p) => p.status === ResultPublicationStatus.PUBLISHED);
    const latestDraftOrVerified = publications.find(
      (p) => p.status === ResultPublicationStatus.DRAFT || p.status === ResultPublicationStatus.VERIFIED
    );

    const pubTimestamp = latestPublished?.publishedAtUtc || latestPublished?.createdAtUtc;

    const reopenedEvaluation = await prisma.evaluation.findFirst({
      where: {
        submissionVersion: {
          submission: { roundId },
        },
        OR: [
          { status: 'REOPENED' },
          ...(latestPublished
            ? [
                {
                  reopenedAtUtc: {
                    gt: pubTimestamp!,
                  },
                },
              ]
            : []),
        ],
      },
      select: {
        id: true,
        status: true,
        reopenedAtUtc: true,
        reopenedReason: true,
      },
    });

    const isOutdated = !!(latestPublished && reopenedEvaluation);

    return {
      roundId,
      hasPublishedResults: !!latestPublished,
      latestPublishedRevision: latestPublished?.revisionNumber ?? null,
      publishedAtUtc: latestPublished?.publishedAtUtc ?? null,
      isOutdated,
      outdatedReason: isOutdated
        ? reopenedEvaluation?.status === 'REOPENED'
          ? `An evaluation is currently reopened for correction (${reopenedEvaluation.reopenedReason || 'Correction in progress'})`
          : `An evaluation was corrected after Revision #${latestPublished?.revisionNumber} was published. A new draft publication is required to update official results.`
        : null,
      latestDraftRevision: latestDraftOrVerified?.revisionNumber ?? null,
      latestDraftStatus: latestDraftOrVerified?.status ?? null,
      publications: publications.map((p) => ({
        id: p.id,
        revisionNumber: p.revisionNumber,
        status: p.status,
        verifiedAtUtc: p.verifiedAtUtc,
        publishedAtUtc: p.publishedAtUtc,
        createdAtUtc: p.createdAtUtc,
      })),
    };
  }
}
