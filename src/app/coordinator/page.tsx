import { requirePageAuth } from '@/server/dal/page-auth';
import { Role } from '@prisma/client';
import { prisma } from '@/server/db/client';
import CoordinatorClient from './coordinator-client';

export default async function CoordinatorPage() {
  const ctx = await requirePageAuth([Role.COORDINATOR, Role.ADMIN], '/coordinator');
  const assignment = await prisma.coordinatorAssignment.findFirst({
    where: { userId: ctx.user.id },
    include: { room: { select: { id: true, name: true, isLoginLocked: true } } },
  });
  const fallbackRoom =
    !assignment && ctx.user.role === Role.ADMIN
      ? await prisma.eventRoom.findFirst({
          orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
          select: { id: true, name: true, isLoginLocked: true },
        })
      : null;
  const room = assignment?.room ?? fallbackRoom;

  const [dbTeams, dbUsedVerifications, dbLogs] = await Promise.all([
    room?.id
      ? prisma.team.findMany({
          where: { roomId: room.id },
          orderBy: { teamCode: 'asc' },
          include: {
            members: {
              include: {
                user: {
                  select: {
                    id: true,
                    username: true,
                  },
                },
              },
            },
          },
        })
      : Promise.resolve([]),
    room?.id
      ? prisma.participantLoginVerification.findMany({
          where: { roomId: room.id, usedAtUtc: { not: null } },
          select: { userId: true },
        })
      : Promise.resolve([]),
    prisma.auditLog.findMany({
      orderBy: { createdAtUtc: 'desc' },
      take: 30,
      select: {
        actorUsername: true,
        action: true,
        targetId: true,
        newValues: true,
        reason: true,
        createdAtUtc: true,
      },
    }),
  ]);

  const warningCounts = new Map<string, number>();
  const latestCheckInOverride = new Map<string, boolean>();
  const grievanceSet = new Set<string>();

  for (const log of [...dbLogs].reverse()) {
    const vals = (log.newValues as Record<string, any> | null) ?? {};
    const teamCode = typeof vals.teamCode === 'string' ? vals.teamCode : '';
    if (log.action === 'ISSUE_WARNING' && teamCode) {
      warningCounts.set(teamCode, (warningCounts.get(teamCode) ?? 0) + 1);
    } else if (log.action === 'TOGGLE_CHECKIN' && teamCode && typeof vals.checkedIn === 'boolean') {
      latestCheckInOverride.set(teamCode, vals.checkedIn);
    } else if (log.action === 'SUBMIT_GRIEVANCE') {
      grievanceSet.add(log.actorUsername);
    }
  }

  const usedOtpUserIds = new Set(dbUsedVerifications.map((v) => v.userId));

  const initialParticipants = dbTeams.map((t) => {
    const hasUsedOtp = t.members.some((m) => usedOtpUserIds.has(m.user.id));
    const checkedIn = latestCheckInOverride.has(t.teamCode)
      ? latestCheckInOverride.get(t.teamCode)!
      : hasUsedOtp;
    return {
      id: t.id,
      code: t.teamCode,
      online: hasUsedOtp,
      checkedIn,
      hasGrievance: grievanceSet.size > 0 && t.members.some((m) => grievanceSet.has(m.user.username)),
      warnings: warningCounts.get(t.teamCode) ?? 0,
    };
  });

  const initialHistory = dbLogs.map((log) => ({
    time: log.createdAtUtc.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
    actor: log.actorUsername,
    action: log.reason || log.action,
  }));

  return (
    <CoordinatorClient
      user={ctx.user}
      assignedRoomId={room?.id}
      assignedRoomName={room?.name || 'Unassigned Room'}
      initialIsLoginLocked={room?.isLoginLocked ?? true}
      initialParticipants={initialParticipants.length > 0 ? initialParticipants : undefined}
      initialHistory={initialHistory.length > 0 ? initialHistory : undefined}
    />
  );
}
