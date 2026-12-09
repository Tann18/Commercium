import { requirePageAuth } from '@/server/dal/page-auth';
import { Role } from '@prisma/client';
import { prisma } from '@/server/db/client';
import { CaseDAL } from '@/server/dal/case';
import ParticipantClient from './participant-client';

export default async function ParticipantPage() {
  const ctx = await requirePageAuth([Role.PARTICIPANT, Role.ADMIN], '/participant');

  const membership = await prisma.teamMember.findFirst({
    where: { userId: ctx.user.id },
    include: {
      team: {
        select: {
          id: true,
          teamCode: true,
          roomId: true,
          room: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      },
    },
  });

  const teamId = membership?.team?.id;
  const roomId = membership?.team?.roomId;

  let assignedCoordinators: Array<{ name: string; contact: string }> = [];
  if (roomId) {
    try {
      const coords = await prisma.coordinatorAssignment.findMany({
        where: { roomId },
        include: {
          user: {
            select: {
              fullName: true,
              username: true,
            },
          },
        },
      });
      assignedCoordinators = coords.map((c) => ({
        name: c.user.fullName,
        contact: c.user.username,
      }));
    } catch (err) {
      console.error('[ParticipantPage] Failed loading room coordinators:', err);
    }
  }

  const dbRounds = roomId
    ? await prisma.round.findMany({
        where: { roomId },
        orderBy: { roundNumber: 'asc' },
        select: {
          id: true,
          roundNumber: true,
          title: true,
          description: true,
          status: true,
          deadlineUtc: true,
          submissions: teamId
            ? {
                where: { teamId },
                select: { id: true, currentVersionId: true },
              }
            : false,
        },
      })
    : [];

  const casesByRound = new Map<string, Array<{ id: string; title: string; mimeType: string }>>();
  if (dbRounds.length > 0) {
    await Promise.all(
      dbRounds.map(async (r) => {
        try {
          const docs = await CaseDAL.listCaseDocumentsForRound(ctx, r.id);
          casesByRound.set(
            r.id,
            docs.map((doc) => ({
              id: doc.id,
              title: doc.title,
              mimeType: doc.objectKey.toLowerCase().endsWith('.docx')
                ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
                : 'application/pdf',
            }))
          );
        } catch (err) {
          console.error('[ParticipantPage] Failed loading round case docs:', err);
          casesByRound.set(r.id, []);
        }
      })
    );
  }

  const nowMs = Date.now();
  const initialRounds = dbRounds.map((r) => {
    const remainingSec = Math.max(0, Math.floor((r.deadlineUtc.getTime() - nowMs) / 1000));
    const hasAcceptedSubmission =
      Array.isArray(r.submissions) && r.submissions.some((s) => Boolean(s.currentVersionId));
    const isClosed = r.status !== 'DRAFT' && r.status !== 'RELEASED';

    return {
      id: r.id,
      roundLabel: `Round ${r.roundNumber}`,
      caseLabel: r.title,
      initialSeconds: isClosed ? null : remainingSec,
      status: hasAcceptedSubmission ? ('completed' as const) : ('new' as const),
      statusText: hasAcceptedSubmission ? 'Completed ✓' : 'New',
      hint: hasAcceptedSubmission ? 'Submission received' : 'Click to open case & submit',
      caseSections: r.description
        ? {
            overview: r.description,
            context: `Active room challenge for ${membership?.team?.room?.name || 'assigned room'}. Ensure your team blind code (${membership?.team?.teamCode || 'TEAM'}) is used inside your deck rather than institution identifiers.`,
            deliverables: [
              'Upload your submission in PDF or DOCX format via the Submissions panel below before the round deadline.',
            ],
          }
        : undefined,
      caseDocuments: casesByRound.get(r.id) || [],
    };
  });

  let initialVersions: Array<{
    id: string;
    versionNumber: number;
    fileName: string;
    fileSizeBytes: string;
    mimeType: string;
    roundLabel?: string;
    checksumSha256: string;
    status: 'ACCEPTED' | 'LATE' | 'SUPERSEDED' | 'REJECTED';
    submittedAtUtc: string;
  }> = [];

  if (teamId) {
    try {
      const dbVersions = await prisma.submissionVersion.findMany({
        where: { submission: { teamId } },
        orderBy: { submittedAtUtc: 'desc' },
        take: 25,
        select: {
          id: true,
          versionNumber: true,
          fileName: true,
          fileSizeBytes: true,
          mimeType: true,
          checksumSha256: true,
          status: true,
          submittedAtUtc: true,
          submission: {
            select: {
              round: {
                select: {
                  roundNumber: true,
                },
              },
            },
          },
        },
      });

      initialVersions = dbVersions.map((v) => ({
        id: v.id,
        versionNumber: v.versionNumber,
        fileName: v.fileName,
        fileSizeBytes: `${Math.max(0.1, Number(v.fileSizeBytes) / (1024 * 1024)).toFixed(1)} MB`,
        mimeType: v.mimeType,
        roundLabel: v.submission?.round?.roundNumber
          ? `Round ${v.submission.round.roundNumber}`
          : `v${v.versionNumber}`,
        checksumSha256: v.checksumSha256,
        status: v.status as 'ACCEPTED' | 'LATE' | 'SUPERSEDED' | 'REJECTED',
        submittedAtUtc: v.submittedAtUtc.toLocaleString('en-US', {
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        }),
      }));
    } catch (err) {
      console.error('[ParticipantPage] Failed loading submission versions:', err);
    }
  }

  return (
    <ParticipantClient
      user={ctx.user}
      assignedTeamId={teamId}
      assignedRoomName={membership?.team?.room?.name || 'Unassigned Room'}
      assignedTeamCode={membership?.team?.teamCode}
      assignedCoordinators={assignedCoordinators}
      clientIp={ctx.session?.ipAddress}
      initialRounds={initialRounds.length > 0 ? initialRounds : undefined}
      initialVersions={initialVersions}
    />
  );
}
