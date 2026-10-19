import { requirePageAuth } from '@/server/dal/page-auth';
import { Role } from '@prisma/client';
import CoordinatorClient from './coordinator-client';

export default async function CoordinatorPage() {
  const ctx = await requirePageAuth([Role.COORDINATOR, Role.ADMIN], '/coordinator');
  return <CoordinatorClient user={ctx.user} />;
}
