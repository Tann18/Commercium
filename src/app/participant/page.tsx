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
          teamCode: true,
          room: { select: { name: true } },
        },
      },
    },
  });
  return (
    <ParticipantClient
      user={ctx.user}
      assignedRoomName={membership?.team?.room?.name || 'Unassigned Room'}
      assignedTeamCode={membership?.team?.teamCode}
    />
  );
}
