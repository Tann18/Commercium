import { requirePageAuth } from '@/server/dal/page-auth';
import { Role } from '@prisma/client';
import { loadJudgeWorkspace } from '@/server/dal/judge-workspace';
import JudgeDeskClient from './judge-client';

export default async function JudgePage() {
  const ctx = await requirePageAuth([Role.JUDGE, Role.ADMIN], '/judge');
  const workspace = await loadJudgeWorkspace(ctx);

  return (
    <JudgeDeskClient
      user={ctx.user}
      assignedRoomName={workspace?.roomName || 'Assigned Room'}
      initialWorkspace={workspace}
    />
  );
}
