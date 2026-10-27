import { prisma } from '../db/client';
import {
  SessionContext,
  AuthorizationError,
  NotFoundError,
  ValidationError,
  ConflictError,
} from '../dal/types';
import { AuthDAL } from '../dal/auth';
import { ScoringEngine } from './engine';
import { PublicationDAL } from './publication';
import { ResultsSnapshot, TeamScoreCalculation } from './types';
import {
  Role,
  RoundStatus,
  AdvancementPolicyType,
  CutoffTiePolicy,
  QualificationDecisionStatus,
  TeamQualificationStatus,
  ResultPublicationStatus,
} from '@prisma/client';

export interface ConfigureQualificationPolicyInput {
  policyType: AdvancementPolicyType;
  topN?: number;
  scoreThreshold?: number;
  percentageThreshold?: number;
  cutoffTiePolicy?: CutoffTiePolicy;
  destinationRoundId?: string | null;
}

export interface TeamQualificationPreviewItem {
  teamId: string;
  teamCode: string;
  teamName: string;
  rank: number;
  finalScore: number;
  hasRequiredEvaluations: boolean;
  status: TeamQualificationStatus;
  isCutoffTied: boolean;
  tieBreakReason?: string;
  reason: string;
}

export interface QualificationPreviewResult {
  roundId: string;
  roundTitle: string;
  roomId: string;
  policy: {
    policyType: AdvancementPolicyType;
    topN?: number;
    scoreThreshold?: number;
    percentageThreshold?: number;
    cutoffTiePolicy: CutoffTiePolicy;
    destinationRoundId?: string | null;
    destinationRoundTitle?: string | null;
  };
  publication: {
    hasPublishedResults: boolean;
    latestPublishedRevision: number | null;
    publishedAtUtc: Date | null;
    isOutdated: boolean;
    outdatedReason: string | null;
    isProvisional: boolean;
  };
  quorumSatisfied: boolean;
  quorumShortfallDetails?: string;
  teams: TeamQualificationPreviewItem[];
  qualifiedCount: number;
  eliminatedCount: number;
  tiedAtCutoffCount: number;
  canApproveAdvancement: boolean;
  approvalBlockers: string[];
}

export interface ApproveAdvancementInput {
  destinationRoundId?: string | null;
}

export interface ApproveAdvancementResult {
  decisionId: string;
  sourceRoundId: string;
  destinationRoundId?: string | null;
  destinationRoundTitle?: string | null;
  publicationRevisionNumber: number;
  status: QualificationDecisionStatus;
  qualifiedCount: number;
  eliminatedCount: number;
  records: Array<{
    teamId: string;
    teamCode: string;
    rank: number;
    score: number;
    status: TeamQualificationStatus;
    isCutoffTied: boolean;
    advancedToRoundId?: string | null;
  }>;
}

export class QualificationEngine {
  /**
   * Deterministically evaluates qualification standings based on policy and score calculations.
   */
  static evaluateAdvancement(
    rankings: TeamScoreCalculation[],
    policy: {
      policyType: AdvancementPolicyType;
      topN?: number | null;
      scoreThreshold?: number | null;
      percentageThreshold?: number | null;
      cutoffTiePolicy: CutoffTiePolicy;
    }
  ): TeamQualificationPreviewItem[] {
    if (!rankings || rankings.length === 0) {
      return [];
    }

    // Sort rankings by rank ascending (already sorted by ScoringEngine, but ensure stable ordering)
    const sorted = [...rankings].sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      if (b.finalScore !== a.finalScore) return b.finalScore - a.finalScore;
      return a.teamCode.localeCompare(b.teamCode);
    });

    const items: TeamQualificationPreviewItem[] = [];

    // Identify teams ineligible due to incomplete evaluations / lack of quorum
    const eligibleTeams: TeamScoreCalculation[] = [];
    for (const r of sorted) {
      if (!r.hasRequiredEvaluations) {
        items.push({
          teamId: r.teamId,
          teamCode: r.teamCode,
          teamName: r.teamName,
          rank: r.rank,
          finalScore: r.finalScore,
          hasRequiredEvaluations: false,
          status: TeamQualificationStatus.RECUSED_INELIGIBLE,
          isCutoffTied: false,
          reason: 'Ineligible: Required judge evaluations or quorum not met',
        });
      } else {
        eligibleTeams.push(r);
      }
    }

    if (eligibleTeams.length === 0) {
      return items;
    }

    // Policy 1: NO_AUTOMATIC_ADVANCEMENT
    if (policy.policyType === AdvancementPolicyType.NO_AUTOMATIC_ADVANCEMENT) {
      for (const r of eligibleTeams) {
        items.push({
          teamId: r.teamId,
          teamCode: r.teamCode,
          teamName: r.teamName,
          rank: r.rank,
          finalScore: r.finalScore,
          hasRequiredEvaluations: true,
          status: TeamQualificationStatus.ELIMINATED,
          isCutoffTied: false,
          reason: 'Automatic advancement is disabled for this round',
        });
      }
      return items;
    }

    // Policy 2: MANUAL_REVIEW
    if (policy.policyType === AdvancementPolicyType.MANUAL_REVIEW) {
      for (const r of eligibleTeams) {
        items.push({
          teamId: r.teamId,
          teamCode: r.teamCode,
          teamName: r.teamName,
          rank: r.rank,
          finalScore: r.finalScore,
          hasRequiredEvaluations: true,
          status: TeamQualificationStatus.ELIMINATED,
          isCutoffTied: false,
          reason: 'Manual review required; no automatic advancement applied',
        });
      }
      return items;
    }

    // Policy 3: SCORE_THRESHOLD
    if (policy.policyType === AdvancementPolicyType.SCORE_THRESHOLD) {
      const threshold = Number(policy.scoreThreshold ?? 0);
      for (const r of eligibleTeams) {
        const qualified = r.finalScore >= threshold;
        items.push({
          teamId: r.teamId,
          teamCode: r.teamCode,
          teamName: r.teamName,
          rank: r.rank,
          finalScore: r.finalScore,
          hasRequiredEvaluations: true,
          status: qualified ? TeamQualificationStatus.QUALIFIED : TeamQualificationStatus.ELIMINATED,
          isCutoffTied: false,
          reason: qualified
            ? `Final score (${r.finalScore}) meets or exceeds threshold (${threshold})`
            : `Final score (${r.finalScore}) is below required threshold (${threshold})`,
        });
      }
      return items;
    }

    // Policy 4 & 5: TOP_N or PERCENTAGE_THRESHOLD
    let targetN = 1;
    if (policy.policyType === AdvancementPolicyType.PERCENTAGE_THRESHOLD) {
      const pct = Number(policy.percentageThreshold ?? 50);
      targetN = Math.max(1, Math.round(eligibleTeams.length * (pct / 100)));
    } else {
      targetN = Math.max(1, policy.topN ?? 1);
    }

    // If eligible teams are fewer than or equal to targetN, all qualify
    if (eligibleTeams.length <= targetN) {
      for (const r of eligibleTeams) {
        items.push({
          teamId: r.teamId,
          teamCode: r.teamCode,
          teamName: r.teamName,
          rank: r.rank,
          finalScore: r.finalScore,
          hasRequiredEvaluations: true,
          status: TeamQualificationStatus.QUALIFIED,
          isCutoffTied: false,
          reason: `Rank #${r.rank} qualifies within top ${targetN} spots`,
        });
      }
      return items;
    }

    // Cutoff boundary analysis
    const cutoffIndex = targetN - 1;
    const cutoffTeam = eligibleTeams[cutoffIndex];
    const cutoffScore = cutoffTeam.finalScore;

    // Find all eligible teams with score equal to cutoffScore
    const tiedAtCutoffIndices: number[] = [];
    for (let i = 0; i < eligibleTeams.length; i++) {
      if (Math.abs(eligibleTeams[i].finalScore - cutoffScore) < 1e-6) {
        tiedAtCutoffIndices.push(i);
      }
    }

    // A cutoff tie exists IF the tied group spans across the cutoff boundary
    // i.e. at least one tied team is at or before cutoffIndex, and at least one is after cutoffIndex
    const spansCutoff =
      tiedAtCutoffIndices.some((idx) => idx <= cutoffIndex) &&
      tiedAtCutoffIndices.some((idx) => idx > cutoffIndex);

    const tiedIndicesSet = new Set(tiedAtCutoffIndices);

    for (let i = 0; i < eligibleTeams.length; i++) {
      const r = eligibleTeams[i];
      const isTiedAtCutoff = spansCutoff && tiedIndicesSet.has(i);

      if (!spansCutoff) {
        // No tie spanning cutoff boundary
        const qualified = i <= cutoffIndex;
        items.push({
          teamId: r.teamId,
          teamCode: r.teamCode,
          teamName: r.teamName,
          rank: r.rank,
          finalScore: r.finalScore,
          hasRequiredEvaluations: true,
          status: qualified ? TeamQualificationStatus.QUALIFIED : TeamQualificationStatus.ELIMINATED,
          isCutoffTied: false,
          reason: qualified
            ? `Rank #${r.rank} qualifies within top ${targetN} positions`
            : `Rank #${r.rank} falls outside top ${targetN} qualification cutoff`,
        });
      } else {
        // Tie spans cutoff boundary: apply CutoffTiePolicy
        if (i < Math.min(...tiedAtCutoffIndices)) {
          // Strictly above cutoff group
          items.push({
            teamId: r.teamId,
            teamCode: r.teamCode,
            teamName: r.teamName,
            rank: r.rank,
            finalScore: r.finalScore,
            hasRequiredEvaluations: true,
            status: TeamQualificationStatus.QUALIFIED,
            isCutoffTied: false,
            reason: `Rank #${r.rank} qualifies strictly above cutoff`,
          });
        } else if (i > Math.max(...tiedAtCutoffIndices)) {
          // Strictly below cutoff group
          items.push({
            teamId: r.teamId,
            teamCode: r.teamCode,
            teamName: r.teamName,
            rank: r.rank,
            finalScore: r.finalScore,
            hasRequiredEvaluations: true,
            status: TeamQualificationStatus.ELIMINATED,
            isCutoffTied: false,
            reason: `Rank #${r.rank} falls strictly below cutoff`,
          });
        } else {
          // Inside the cutoff tied group
          switch (policy.cutoffTiePolicy) {
            case CutoffTiePolicy.TIE_BREAKER_STRICT: {
              const qualified = i <= cutoffIndex;
              items.push({
                teamId: r.teamId,
                teamCode: r.teamCode,
                teamName: r.teamName,
                rank: r.rank,
                finalScore: r.finalScore,
                hasRequiredEvaluations: true,
                status: qualified ? TeamQualificationStatus.QUALIFIED : TeamQualificationStatus.ELIMINATED,
                isCutoffTied: true,
                tieBreakReason: r.tieBreakReason,
                reason: qualified
                  ? `Qualified at cutoff via tie-breaker resolution (${r.tieBreakReason || 'tie-breaker policy'})`
                  : `Eliminated at cutoff via tie-breaker resolution (${r.tieBreakReason || 'tie-breaker policy'})`,
              });
              break;
            }

            case CutoffTiePolicy.ADVANCE_ALL_TIED: {
              items.push({
                teamId: r.teamId,
                teamCode: r.teamCode,
                teamName: r.teamName,
                rank: r.rank,
                finalScore: r.finalScore,
                hasRequiredEvaluations: true,
                status: TeamQualificationStatus.QUALIFIED,
                isCutoffTied: true,
                tieBreakReason: r.tieBreakReason,
                reason: `Qualified: ADVANCE_ALL_TIED policy applied to cutoff tie at score ${cutoffScore}`,
              });
              break;
            }

            case CutoffTiePolicy.ELIMINATE_ALL_TIED: {
              items.push({
                teamId: r.teamId,
                teamCode: r.teamCode,
                teamName: r.teamName,
                rank: r.rank,
                finalScore: r.finalScore,
                hasRequiredEvaluations: true,
                status: TeamQualificationStatus.ELIMINATED,
                isCutoffTied: true,
                tieBreakReason: r.tieBreakReason,
                reason: `Eliminated: ELIMINATE_ALL_TIED policy applied to cutoff tie at score ${cutoffScore}`,
              });
              break;
            }
          }
        }
      }
    }

    return items;
  }

  /**
   * Previews qualification standings for a round.
   * Authorized for Admins and Room Coordinators.
   */
  static async previewQualification(
    ctx: SessionContext,
    roundId: string
  ): Promise<QualificationPreviewResult> {
    AuthDAL.requireRole(ctx, [Role.ADMIN, Role.COORDINATOR]);

    const round = await prisma.round.findUnique({
      where: { id: roundId },
      include: {
        room: true,
        qualificationPolicy: {
          include: {
            destinationRound: true,
          },
        },
      },
    });

    if (!round) {
      throw new NotFoundError('Round not found');
    }

    await AuthDAL.requireCoordinatorRoom(ctx, round.roomId);

    // Publication status
    const pubStatus = await PublicationDAL.getPublicationStatus(roundId);

    // Determine rankings:
    // If official published results exist and are not outdated, use the published snapshot.
    // Otherwise, calculate fresh snapshot.
    let snapshot: ResultsSnapshot;
    let isProvisional = false;

    if (pubStatus.hasPublishedResults && !pubStatus.isOutdated) {
      const pub = await prisma.resultPublication.findFirst({
        where: { roundId, revisionNumber: pubStatus.latestPublishedRevision! },
      });
      if (pub && pub.resultsSnapshot) {
        snapshot = pub.resultsSnapshot as unknown as ResultsSnapshot;
      } else {
        snapshot = await ScoringEngine.calculateRoundSnapshot(roundId);
        isProvisional = true;
      }
    } else {
      snapshot = await ScoringEngine.calculateRoundSnapshot(roundId);
      isProvisional = true;
    }

    // Default policy if none configured
    const currentPolicy = round.qualificationPolicy || {
      policyType: AdvancementPolicyType.NO_AUTOMATIC_ADVANCEMENT,
      topN: null,
      scoreThreshold: null,
      percentageThreshold: null,
      cutoffTiePolicy: CutoffTiePolicy.TIE_BREAKER_STRICT,
      destinationRoundId: null,
      destinationRound: null,
    };

    const teamItems = this.evaluateAdvancement(snapshot.rankings, {
      policyType: currentPolicy.policyType,
      topN: currentPolicy.topN,
      scoreThreshold: currentPolicy.scoreThreshold ? Number(currentPolicy.scoreThreshold) : null,
      percentageThreshold: currentPolicy.percentageThreshold ? Number(currentPolicy.percentageThreshold) : null,
      cutoffTiePolicy: currentPolicy.cutoffTiePolicy,
    });

    // Check quorum satisfaction across all participating teams
    const teamsWithSubmissions = snapshot.rankings.length;
    const teamsMeetingQuorum = snapshot.rankings.filter((r) => r.hasRequiredEvaluations).length;
    const quorumSatisfied = teamsWithSubmissions > 0 && teamsWithSubmissions === teamsMeetingQuorum;

    const approvalBlockers: string[] = [];
    if (ctx.user.role !== Role.ADMIN) {
      approvalBlockers.push('Only administrators can approve official advancement decisions');
    }
    if (!pubStatus.hasPublishedResults) {
      approvalBlockers.push('Round results must be officially verified and published before advancement');
    }
    if (pubStatus.isOutdated) {
      approvalBlockers.push(
        pubStatus.outdatedReason || 'Published results are outdated due to reopened evaluations; republication required'
      );
    }
    if (!quorumSatisfied) {
      approvalBlockers.push(
        `Judge quorum incomplete: ${teamsMeetingQuorum}/${teamsWithSubmissions} submitted teams have required evaluations`
      );
    }
    if (currentPolicy.policyType === AdvancementPolicyType.NO_AUTOMATIC_ADVANCEMENT) {
      approvalBlockers.push('Advancement policy is set to NO_AUTOMATIC_ADVANCEMENT');
    }

    if (currentPolicy.destinationRoundId) {
      const destRound = await prisma.round.findUnique({
        where: { id: currentPolicy.destinationRoundId },
      });
      if (!destRound) {
        approvalBlockers.push(`Destination round ${currentPolicy.destinationRoundId} does not exist`);
      } else if (
        destRound.status === RoundStatus.RELEASED ||
        destRound.status === RoundStatus.SUBMISSIONS_CLOSED ||
        destRound.status === RoundStatus.EVALUATION ||
        destRound.status === RoundStatus.FINALIZED ||
        destRound.status === RoundStatus.ARCHIVED
      ) {
        approvalBlockers.push(
          `Destination round "${destRound.title}" is in ${destRound.status} status and cannot be overwritten`
        );
      }
    }

    const qualifiedCount = teamItems.filter((t) => t.status === TeamQualificationStatus.QUALIFIED).length;
    const eliminatedCount = teamItems.filter((t) => t.status === TeamQualificationStatus.ELIMINATED).length;
    const tiedAtCutoffCount = teamItems.filter((t) => t.isCutoffTied).length;

    return {
      roundId: round.id,
      roundTitle: round.title,
      roomId: round.roomId,
      policy: {
        policyType: currentPolicy.policyType,
        topN: currentPolicy.topN ?? undefined,
        scoreThreshold: currentPolicy.scoreThreshold ? Number(currentPolicy.scoreThreshold) : undefined,
        percentageThreshold: currentPolicy.percentageThreshold ? Number(currentPolicy.percentageThreshold) : undefined,
        cutoffTiePolicy: currentPolicy.cutoffTiePolicy,
        destinationRoundId: currentPolicy.destinationRoundId,
        destinationRoundTitle: currentPolicy.destinationRound?.title ?? null,
      },
      publication: {
        hasPublishedResults: pubStatus.hasPublishedResults,
        latestPublishedRevision: pubStatus.latestPublishedRevision,
        publishedAtUtc: pubStatus.publishedAtUtc,
        isOutdated: pubStatus.isOutdated,
        outdatedReason: pubStatus.outdatedReason,
        isProvisional,
      },
      quorumSatisfied,
      quorumShortfallDetails: quorumSatisfied
        ? undefined
        : `${teamsMeetingQuorum}/${teamsWithSubmissions} teams met judge quorum`,
      teams: teamItems,
      qualifiedCount,
      eliminatedCount,
      tiedAtCutoffCount,
      canApproveAdvancement: approvalBlockers.length === 0,
      approvalBlockers,
    };
  }

  /**
   * Approves qualification decisions and executes team advancement to the destination round.
   * Strictly privileged operation (Admin only).
   */
  static async approveAdvancement(
    ctx: SessionContext,
    roundId: string,
    input?: ApproveAdvancementInput
  ): Promise<ApproveAdvancementResult> {
    // 1. Authorization: Administrator only
    AuthDAL.requireRole(ctx, [Role.ADMIN]);

    const result = await prisma.$transaction(async (tx) => {
      // 2. Lock source Round for serialization
      await tx.$queryRaw`SELECT id FROM "Round" WHERE id = ${roundId} FOR UPDATE;`;

      const round = await tx.round.findUniqueOrThrow({
        where: { id: roundId },
        include: {
          room: true,
          qualificationPolicy: {
            include: { destinationRound: true },
          },
        },
      });

      // 3. Verify Publication Prerequisite
      const latestPublished = await tx.resultPublication.findFirst({
        where: {
          roundId,
          status: ResultPublicationStatus.PUBLISHED,
        },
        orderBy: { revisionNumber: 'desc' },
      });

      if (!latestPublished) {
        throw new ValidationError(
          'Official advancement approval requires verified and published round results'
        );
      }

      // Check publication freshness and recusal exclusion
      await PublicationDAL.validatePublicationFreshness(roundId, latestPublished.resultsSnapshot, tx);

      // Check if any evaluation has been reopened
      const pubTimestamp = latestPublished.publishedAtUtc || latestPublished.createdAtUtc;
      const reopenedEval = await tx.evaluation.findFirst({
        where: {
          submissionVersion: {
            submission: { roundId },
          },
          OR: [
            { status: 'REOPENED' },
            { reopenedAtUtc: { gt: pubTimestamp } },
          ],
        },
      });

      if (reopenedEval) {
        throw new ValidationError(
          'Cannot approve advancement: source results are invalidated by reopened evaluations. A new publication revision is required.'
        );
      }

      // 4. Resolve Policy
      const policyRecord = round.qualificationPolicy;
      if (!policyRecord) {
        throw new ValidationError('No advancement policy configured for this round');
      }

      if (policyRecord.policyType === AdvancementPolicyType.NO_AUTOMATIC_ADVANCEMENT) {
        throw new ValidationError('Cannot advance teams: policy is set to NO_AUTOMATIC_ADVANCEMENT');
      }

      // 5. Destination Round Validation
      const destRoundId = input?.destinationRoundId !== undefined
        ? input.destinationRoundId
        : policyRecord.destinationRoundId;

      let destinationRound: any = null;
      if (destRoundId) {
        destinationRound = await tx.round.findUnique({
          where: { id: destRoundId },
        });

        if (!destinationRound) {
          throw new NotFoundError(`Destination round ${destRoundId} not found`);
        }

        // Prevent overwriting active or completed destination round
        if (
          destinationRound.status === RoundStatus.RELEASED ||
          destinationRound.status === RoundStatus.SUBMISSIONS_CLOSED ||
          destinationRound.status === RoundStatus.EVALUATION ||
          destinationRound.status === RoundStatus.FINALIZED ||
          destinationRound.status === RoundStatus.ARCHIVED
        ) {
          throw new ConflictError(
            `Destination round "${destinationRound.title}" is already in ${destinationRound.status} status and cannot receive new automated team assignments`
          );
        }
      }

      // 6. Calculate deterministic qualification items from the published snapshot
      const snapshot = latestPublished.resultsSnapshot as unknown as ResultsSnapshot;
      const teamItems = this.evaluateAdvancement(snapshot.rankings, {
        policyType: policyRecord.policyType,
        topN: policyRecord.topN,
        scoreThreshold: policyRecord.scoreThreshold ? Number(policyRecord.scoreThreshold) : null,
        percentageThreshold: policyRecord.percentageThreshold ? Number(policyRecord.percentageThreshold) : null,
        cutoffTiePolicy: policyRecord.cutoffTiePolicy,
      });

      // Quorum check: ensure all ranked teams met quorum
      const incompleteTeams = teamItems.filter((t) => !t.hasRequiredEvaluations);
      if (incompleteTeams.length > 0) {
        throw new ValidationError(
          `Cannot approve advancement: ${incompleteTeams.length} teams did not meet judge quorum requirements`
        );
      }

      // 7. Mark any previous approved decision for this source round as SUPERSEDED
      await tx.roundQualificationDecision.updateMany({
        where: {
          sourceRoundId: roundId,
          status: QualificationDecisionStatus.APPROVED,
        },
        data: {
          status: QualificationDecisionStatus.SUPERSEDED,
        },
      });

      // 8. Create new approved RoundQualificationDecision
      const decision = await tx.roundQualificationDecision.create({
        data: {
          sourceRoundId: roundId,
          destinationRoundId: destRoundId,
          publicationRevisionNumber: latestPublished.revisionNumber,
          status: QualificationDecisionStatus.APPROVED,
          policySnapshot: {
            policyType: policyRecord.policyType,
            topN: policyRecord.topN,
            scoreThreshold: policyRecord.scoreThreshold ? Number(policyRecord.scoreThreshold) : null,
            percentageThreshold: policyRecord.percentageThreshold ? Number(policyRecord.percentageThreshold) : null,
            cutoffTiePolicy: policyRecord.cutoffTiePolicy,
            destinationRoundId: destRoundId,
          },
          standingsSnapshot: latestPublished.resultsSnapshot as any,
          approvedByUserId: ctx.user.id,
          approvedAtUtc: new Date(),
        },
      });

      // 9. Insert TeamQualificationRecord rows and advance qualified teams to destination round
      const recordResults: Array<{
        teamId: string;
        teamCode: string;
        rank: number;
        score: number;
        status: TeamQualificationStatus;
        isCutoffTied: boolean;
        advancedToRoundId?: string | null;
      }> = [];

      for (const item of teamItems) {
        const isQualified = item.status === TeamQualificationStatus.QUALIFIED;
        const advancedTo = isQualified && destRoundId ? destRoundId : null;
        const advancedAt = isQualified && destRoundId ? new Date() : null;

        await tx.teamQualificationRecord.create({
          data: {
            decisionId: decision.id,
            teamId: item.teamId,
            rank: item.rank,
            score: item.finalScore,
            status: item.status,
            isCutoffTied: item.isCutoffTied,
            advancedToRoundId: advancedTo,
            advancedAtUtc: advancedAt,
            notes: item.reason,
          },
        });

        // If qualified and destination round exists, idempotent advancement:
        // ensure TeamSubmission exists in destination round
        if (isQualified && destRoundId && destinationRound) {
          await tx.teamSubmission.upsert({
            where: {
              roundId_teamId: {
                roundId: destRoundId,
                teamId: item.teamId,
              },
            },
            create: {
              roomId: destinationRound.roomId,
              roundId: destRoundId,
              teamId: item.teamId,
            },
            update: {},
          });
        }

        recordResults.push({
          teamId: item.teamId,
          teamCode: item.teamCode,
          rank: item.rank,
          score: item.finalScore,
          status: item.status,
          isCutoffTied: item.isCutoffTied,
          advancedToRoundId: advancedTo,
        });
      }

      // 9b. Clean up ghost placeholder team submissions in destination round for teams that are no longer qualified
      if (destRoundId && destinationRound) {
        const qualifiedTeamIds = new Set(
          recordResults
            .filter((r) => r.status === TeamQualificationStatus.QUALIFIED)
            .map((r) => r.teamId)
        );

        const eliminatedPlaceholders = await tx.teamSubmission.findMany({
          where: {
            roundId: destRoundId,
            teamId: { notIn: Array.from(qualifiedTeamIds) },
            currentVersionId: null,
          },
          select: { id: true },
        });

        if (eliminatedPlaceholders.length > 0) {
          const placeholderIds = eliminatedPlaceholders.map((p) => p.id);

          // Delete any unfinalized upload attempts attached to these unsubmitted placeholders
          await tx.uploadAttempt.deleteMany({
            where: {
              submissionId: { in: placeholderIds },
            },
          });

          // Delete the empty placeholder submissions
          await tx.teamSubmission.deleteMany({
            where: {
              id: { in: placeholderIds },
            },
          });
        }
      }

      // 10. Audit Log Entry
      const qualifiedCount = recordResults.filter((r) => r.status === TeamQualificationStatus.QUALIFIED).length;
      const eliminatedCount = recordResults.filter((r) => r.status === TeamQualificationStatus.ELIMINATED).length;

      await tx.$queryRaw`
        SELECT * FROM append_audit_log_entry(
          ${ctx.user.id},
          ${ctx.user.username},
          ${ctx.user.role}::"Role",
          'APPROVE_ROUND_ADVANCEMENT',
          'RoundQualificationDecision',
          ${decision.id},
          NULL,
          ${JSON.stringify({
            sourceRoundId: roundId,
            destinationRoundId: destRoundId,
            publicationRevisionNumber: latestPublished.revisionNumber,
            qualifiedCount,
            eliminatedCount,
            policyType: policyRecord.policyType,
          })}::JSONB,
          'Approved official team qualification and advanced qualified teams',
          ${ctx.session?.ipAddress || '127.0.0.1'}
        );
      `;

      return {
        decisionId: decision.id,
        sourceRoundId: roundId,
        destinationRoundId: destRoundId,
        destinationRoundTitle: destinationRound?.title ?? null,
        publicationRevisionNumber: latestPublished.revisionNumber,
        status: decision.status,
        qualifiedCount,
        eliminatedCount,
        records: recordResults,
      };
    });

    try {
      const { QualificationDAL } = await import('../dal/qualification');
      QualificationDAL.clearDecisionCache();
    } catch {
      // Non-fatal if DAL import fails
    }

    return result;
  }

  /**
   * Checks whether a recorded qualification decision has become stale/outdated.
   */
  static async checkDecisionFreshness(decisionId: string) {
    const decision = await prisma.roundQualificationDecision.findUnique({
      where: { id: decisionId },
      include: { sourceRound: true },
    });

    if (!decision) {
      throw new NotFoundError('Qualification decision not found');
    }

    const { sourceRoundId, publicationRevisionNumber, approvedAtUtc } = decision;

    // 1. Check if newer publication revision exists
    const newerPublication = await prisma.resultPublication.findFirst({
      where: {
        roundId: sourceRoundId,
        status: ResultPublicationStatus.PUBLISHED,
        revisionNumber: { gt: publicationRevisionNumber },
      },
    });

    if (newerPublication) {
      return {
        decisionId,
        isFresh: false,
        isOutdated: true,
        reason: `Source round has been republished with Revision #${newerPublication.revisionNumber} (decision was based on Revision #${publicationRevisionNumber})`,
      };
    }

    // 2. Check if any evaluation was reopened after approval
    if (approvedAtUtc) {
      const reopenedEval = await prisma.evaluation.findFirst({
        where: {
          submissionVersion: {
            submission: { roundId: sourceRoundId },
          },
          OR: [
            { status: 'REOPENED' },
            { reopenedAtUtc: { gt: approvedAtUtc } },
          ],
        },
      });

      if (reopenedEval) {
        return {
          decisionId,
          isFresh: false,
          isOutdated: true,
          reason: 'Source evaluation has been reopened for score correction since this decision was approved',
        };
      }
    }

    return {
      decisionId,
      isFresh: true,
      isOutdated: false,
      reason: null,
    };
  }
}
