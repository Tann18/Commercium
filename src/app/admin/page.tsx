import { requirePageAuth } from '@/server/dal/page-auth';
import { Role } from '@prisma/client';
import { prisma } from '@/server/db/client';
import AdminConsoleClient, { AdminInitialData } from './admin-client';

export default async function AdminPage() {
  const ctx = await requirePageAuth([Role.ADMIN], '/admin');

  const [
    activeEvent,
    dbUsers,
    activeSessions,
    dbRooms,
    dbAnnouncements,
    dbLogs,
  ] = await Promise.all([
    prisma.event.findFirst({
      where: { isArchived: false },
      orderBy: { createdAtUtc: 'asc' },
      select: { id: true, name: true },
    }),
    prisma.user.findMany({
      orderBy: [{ role: 'asc' }, { username: 'asc' }],
      take: 200,
      select: {
        id: true,
        username: true,
        fullName: true,
        role: true,
        isActive: true,
      },
    }),
    prisma.session.findMany({
      where: {
        revokedAtUtc: null,
        expiresAtUtc: { gt: new Date() },
      },
      select: { userId: true },
    }),
    prisma.eventRoom.findMany({
      where: { isArchived: false },
      orderBy: { name: 'asc' },
      include: {
        coordinators: {
          include: {
            user: { select: { id: true, fullName: true, username: true } },
          },
        },
        teams: {
          orderBy: { teamCode: 'asc' },
          include: {
            members: { select: { userId: true } },
          },
        },
        rounds: {
          orderBy: { roundNumber: 'asc' },
          include: {
            judgeAssignments: {
              include: {
                judge: { select: { id: true, fullName: true, username: true } },
              },
            },
            scoringRuleVersions: {
              where: { isActive: true },
              include: {
                criteria: { orderBy: { orderIndex: 'asc' } },
              },
            },
            resultPublications: {
              orderBy: { revisionNumber: 'desc' },
              take: 1,
            },
            _count: { select: { submissions: true } },
          },
        },
      },
    }),
    prisma.announcement.findMany({
      orderBy: { createdAtUtc: 'desc' },
      take: 25,
      include: {
        room: { select: { name: true } },
      },
    }),
    prisma.auditLog.findMany({
      where: { action: { in: ['ISSUE_WARNING', 'SUBMIT_GRIEVANCE'] } },
      orderBy: { createdAtUtc: 'desc' },
      take: 30,
      select: {
        id: true,
        action: true,
        actorUsername: true,
        reason: true,
        newValues: true,
        createdAtUtc: true,
      },
    }),
  ]);

  const activeSessionUserIds = new Set(activeSessions.map((s) => s.userId));

  const roleCounts = {
    PARTICIPANT: dbUsers.filter((u) => u.role === Role.PARTICIPANT).length,
    JUDGE: dbUsers.filter((u) => u.role === Role.JUDGE).length,
    COORDINATOR: dbUsers.filter((u) => u.role === Role.COORDINATOR).length,
    ADMIN: dbUsers.filter((u) => u.role === Role.ADMIN).length,
  };

  const rooms = dbRooms.map((r) => {
    const firstRound = r.rounds[0];
    const submissionsCount = r.rounds.reduce((sum, rnd) => sum + rnd._count.submissions, 0);
    const hasPublished = r.rounds.some((rnd) =>
      rnd.resultPublications.some((p) => p.status === 'PUBLISHED')
    );
    const statusLabel = hasPublished
      ? 'Results ready'
      : firstRound?.status === 'RELEASED'
      ? 'Live'
      : r.isActive
      ? 'Active'
      : 'Scheduled';
    return {
      id: r.id,
      name: r.name,
      room: r.isActive ? 'Active Chamber' : 'Standby Chamber',
      teams: r.teams.length,
      submissions: submissionsCount,
      status: statusLabel,
      coordinators:
        r.coordinators.length > 0
          ? r.coordinators.map((c) => c.user.fullName).join(', ')
          : 'Unassigned',
    };
  });

  const portalStatusRows = dbRooms.map((r) => {
    const firstTeam = r.teams[0];
    const firstJudge = r.rounds[0]?.judgeAssignments[0]?.judge;
    const firstCoord = r.coordinators[0]?.user;

    const participantActive = firstTeam
      ? firstTeam.members.some((m) => activeSessionUserIds.has(m.userId))
      : false;
    const judgeActive = firstJudge ? activeSessionUserIds.has(firstJudge.id) : false;
    const coordActive = firstCoord ? activeSessionUserIds.has(firstCoord.id) : false;

    return {
      room: r.name,
      participant: {
        id: firstTeam?.teamCode || '—',
        active: participantActive,
      },
      judge: {
        id: firstJudge?.fullName || firstJudge?.username || '—',
        active: judgeActive,
      },
      coordinator: {
        id: firstCoord?.fullName || firstCoord?.username || '—',
        active: coordActive,
      },
    };
  });

  const allRounds = dbRooms.flatMap((r) =>
    r.rounds.map((rnd) => ({
      id: rnd.id,
      roomName: r.name,
      roundNumber: rnd.roundNumber,
      title: rnd.title,
      latestPublication: rnd.resultPublications[0]
        ? {
            id: rnd.resultPublications[0].id,
            status: rnd.resultPublications[0].status as 'DRAFT' | 'VERIFIED' | 'PUBLISHED',
            rankings: Array.isArray((rnd.resultPublications[0].resultsSnapshot as any)?.rankings)
              ? ((rnd.resultPublications[0].resultsSnapshot as any).rankings as any[]).map((rk) => ({
                  code: rk.teamCode || rk.code || 'TEAM',
                  teamName: rk.teamName || rk.teamCode || 'Team',
                  score: Number(rk.finalScore ?? rk.weightedScore ?? rk.score ?? 0),
                  event: r.name,
                }))
              : [],
          }
        : null,
    }))
  );

  const primaryRound = allRounds[0] ?? null;

  const rubrics = dbRooms.flatMap((r) =>
    r.rounds.flatMap((rnd) =>
      rnd.scoringRuleVersions.flatMap((rv) =>
        rv.criteria.map((c) => ({
          id: c.id,
          roomName: r.name,
          roundTitle: `Round ${rnd.roundNumber} · ${rnd.title}`,
          name: c.name,
          maxMarks: Number(c.maxMarks),
          weight: Number(c.weight),
        }))
      )
    )
  );

  const warnings = dbLogs
    .filter((l) => l.action === 'ISSUE_WARNING')
    .map((l) => {
      const vals = (l.newValues as Record<string, any> | null) ?? {};
      return {
        id: l.id,
        teamCode: String(vals.teamCode || 'TEAM'),
        actor: l.actorUsername,
        reason: l.reason || String(vals.reason || 'Disciplinary notice'),
        time: l.createdAtUtc.toLocaleString('en-US', {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        }),
      };
    });

  const grievances = dbLogs
    .filter((l) => l.action === 'SUBMIT_GRIEVANCE')
    .map((l) => {
      const vals = (l.newValues as Record<string, any> | null) ?? {};
      return {
        id: l.id,
        actor: l.actorUsername,
        category: String(vals.category || 'General'),
        urgency: String(vals.urgency || 'NORMAL'),
        summary: l.reason || String(vals.description || 'Submitted grievance'),
        time: l.createdAtUtc.toLocaleString('en-US', {
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        }),
      };
    });

  const announcements = dbAnnouncements.map((a) => ({
    id: a.id,
    title: a.title,
    body: a.body,
    status: a.status,
    roomName: a.room?.name || 'All Rooms',
    time: (a.publishedAtUtc || a.createdAtUtc).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }),
  }));

  const initialData: AdminInitialData = {
    activeEventId: activeEvent?.id || null,
    roleCounts,
    activeSessionsCount: activeSessionUserIds.size,
    rooms,
    portalStatusRows,
    usersRoster: dbUsers.map((u) => ({
      id: u.id,
      username: u.username,
      role: u.role,
      name: u.fullName,
      status: u.isActive ? 'Active' : 'Inactive',
    })),
    primaryRoundId: primaryRound?.id || null,
    initialPublicationId: primaryRound?.latestPublication?.id || null,
    initialPubStep: primaryRound?.latestPublication?.status || 'DRAFT',
    initialLeaderboard: primaryRound?.latestPublication?.rankings || [],
    rubrics,
    warnings,
    grievances,
    announcements,
  };

  return <AdminConsoleClient user={ctx.user} initialData={initialData} />;
}
