'use server';

import { cookies } from 'next/headers';
import { SessionResolver } from '@/server/dal/session-resolver';
import { RoundDAL, CreateRoundInput, ConfigureRoundInput } from '@/server/dal/round';

async function resolveSessionFromCookies() {
  const cookieStore = await cookies();
  const token = cookieStore.get('session_token')?.value;
  if (!token) {
    throw new Error('Unauthorized: Authentication required');
  }
  return await SessionResolver.resolveSession(token);
}

function serializeRound(round: any) {
  if (!round) return round;
  return {
    ...round,
    weight: round.weight !== undefined && round.weight !== null ? Number(round.weight) : 1.0,
    maxFileSizeBytes: round.maxFileSizeBytes ? round.maxFileSizeBytes.toString() : '52428800',
    caseDocuments: round.caseDocuments?.map((cd: any) => ({
      ...cd,
      fileSizeBytes: cd.fileSizeBytes ? cd.fileSizeBytes.toString() : '0',
    })),
  };
}

export async function createRoundAction(input: CreateRoundInput) {
  try {
    const ctx = await resolveSessionFromCookies();
    const round = await RoundDAL.createRound(ctx, input);
    return { success: true, data: serializeRound(round) };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to create round' };
  }
}

export async function configureRoundAction(roundId: string, input: ConfigureRoundInput) {
  try {
    const ctx = await resolveSessionFromCookies();
    const round = await RoundDAL.configureRound(ctx, roundId, input);
    return { success: true, data: serializeRound(round) };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to configure round' };
  }
}

export async function getRoundAction(roundId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const round = await RoundDAL.getRound(ctx, roundId);
    return { success: true, data: serializeRound(round) };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to fetch round' };
  }
}

export async function listRoundsForRoomAction(roomId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const rounds = await RoundDAL.listRoundsForRoom(ctx, roomId);
    return { success: true, data: rounds.map(serializeRound) };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to list rounds' };
  }
}
