import { requirePageAuth } from '@/server/dal/page-auth';
import { Role } from '@prisma/client';
import ParticipantClient from './participant-client';

export default async function ParticipantPage() {
  const ctx = await requirePageAuth([Role.PARTICIPANT, Role.ADMIN], '/participant');
  return <ParticipantClient user={ctx.user} />;
}
