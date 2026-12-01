import { requirePageAuth } from '@/server/dal/page-auth';
import { Role } from '@prisma/client';
import { prisma } from '@/server/db/client';
import JudgeDeskClient from './judge-client';

export default async function JudgePage() {
  const ctx = await requirePageAuth([Role.JUDGE, Role.ADMIN], '/judge');
  const assignment = await prisma.judgeAssignment.findFirst({
    where: { judgeId: ctx.user.id },
    include: {
      round: {
        include: {
          room: { select: { name: true } },
        },
      },
    },
  });
  return (
    <JudgeDeskClient
      user={ctx.user}
      assignedRoomName={assignment?.round?.room?.name || 'Assigned Room'}
    />
  );
}
