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
  return (
    <CoordinatorClient
      user={ctx.user}
      assignedRoomId={room?.id}
      assignedRoomName={room?.name || 'Unassigned Room'}
      initialIsLoginLocked={room?.isLoginLocked ?? true}
    />
  );
}
