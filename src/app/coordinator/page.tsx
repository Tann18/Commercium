import { requirePageAuth } from '@/server/dal/page-auth';
import { Role } from '@prisma/client';
import { prisma } from '@/server/db/client';
import CoordinatorClient from './coordinator-client';

export default async function CoordinatorPage() {
  const ctx = await requirePageAuth([Role.COORDINATOR, Role.ADMIN], '/coordinator');
  const assignment = await prisma.coordinatorAssignment.findFirst({
    where: { userId: ctx.user.id },
    include: { room: { select: { name: true } } },
  });
  return (
    <CoordinatorClient
      user={ctx.user}
      assignedRoomName={assignment?.room?.name || 'Unassigned Room'}
    />
  );
}
