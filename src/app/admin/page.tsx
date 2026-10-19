import { requirePageAuth } from '@/server/dal/page-auth';
import { Role } from '@prisma/client';
import AdminConsoleClient from './admin-client';

export default async function AdminPage() {
  const ctx = await requirePageAuth([Role.ADMIN], '/admin');
  return <AdminConsoleClient user={ctx.user} />;
}
