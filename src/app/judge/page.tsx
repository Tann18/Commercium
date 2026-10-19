import { requirePageAuth } from '@/server/dal/page-auth';
import { Role } from '@prisma/client';
import JudgeDeskClient from './judge-client';

export default async function JudgePage() {
  const ctx = await requirePageAuth([Role.JUDGE, Role.ADMIN], '/judge');
  return <JudgeDeskClient user={ctx.user} />;
}
