import { requirePageAuth } from '@/server/dal/page-auth';
import { Role } from '@prisma/client';
import { prisma } from '@/server/db/client';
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
          room: { select: { id: true, name: true } },
        },
      },
    },
  });

  const teamId = membership?.team?.id;
  const roomId = membership?.team?.roomId;

  const dbRounds = roomId
    ? await prisma.round.findMany({
        where: { roomId },
        orderBy: { roundNumber: 'asc' },
        select: {
          id: true,
          roundNumber: true,
          title: true,
          status: true,
          deadlineUtc: true,
          submissions: teamId
            ? {
                where: { teamId },
                select: { id: true },
              }
            : false,
        },
      })
    : [];

  const nowMs = Date.now();
  const initialRounds = dbRounds.map((r) => {
    const remainingSec = Math.max(0, Math.floor((r.deadlineUtc.getTime() - nowMs) / 1000));
    const hasSubmission = Array.isArray(r.submissions) && r.submissions.length > 0;
    const isClosed = r.status !== 'DRAFT' && r.status !== 'RELEASED';
    return {
      id: r.id,
      roundLabel: `Round ${r.roundNumber}`,
      caseLabel: r.title,
      initialSeconds: isClosed ? null : remainingSec,
      status: hasSubmission ? ('completed' as const) : ('new' as const),
      statusText: hasSubmission ? 'Completed ✓' : 'New',
      hint: hasSubmission ? 'Submission received' : 'Awaiting submission',
    };
  });

  const dbVersions = teamId
    ? await prisma.submissionVersion.findMany({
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
        },
      })
    : [];

  const initialVersions = dbVersions.map((v) => ({
    id: v.id,
    versionNumber: v.versionNumber,
    fileName: v.fileName,
    fileSizeBytes: `${Math.max(0.1, Number(v.fileSizeBytes) / (1024 * 1024)).toFixed(1)} MB`,
    mimeType: v.mimeType,
    checksumSha256: v.checksumSha256,
    status: v.status as 'ACCEPTED' | 'LATE' | 'SUPERSEDED' | 'REJECTED',
    submittedAtUtc: v.submittedAtUtc.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }),
  }));

  return (
    <ParticipantClient
      user={ctx.user}
      assignedTeamId={teamId}
      assignedRoomName={membership?.team?.room?.name || 'Unassigned Room'}
      assignedTeamCode={membership?.team?.teamCode}
      clientIp={ctx.session?.ipAddress}
      initialRounds={initialRounds.length > 0 ? initialRounds : undefined}
      initialVersions={initialVersions.length > 0 ? initialVersions : undefined}
    />
  );
}
