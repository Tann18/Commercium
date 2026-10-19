'use server';

import { cookies } from 'next/headers';
import { SessionResolver } from '@/server/dal/session-resolver';
import { RoomDAL, CreateRoomInput, AssignCoordinatorInput, RemoveCoordinatorInput } from '@/server/dal/room';

async function resolveSessionFromCookies() {
  const cookieStore = await cookies();
  const token = cookieStore.get('session_token')?.value;
  if (!token) {
    throw new Error('Unauthorized: Authentication required');
  }
  return await SessionResolver.resolveSession(token);
}

export async function createRoomAction(input: CreateRoomInput) {
  try {
    const ctx = await resolveSessionFromCookies();
    const room = await RoomDAL.createRoom(ctx, input);
    return { success: true, data: room };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to create room' };
  }
}

export async function assignCoordinatorAction(input: AssignCoordinatorInput) {
  try {
    const ctx = await resolveSessionFromCookies();
    const assignment = await RoomDAL.assignCoordinator(ctx, input);
    return { success: true, data: assignment };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to assign coordinator' };
  }
}

export async function removeCoordinatorAction(input: RemoveCoordinatorInput) {
  try {
    const ctx = await resolveSessionFromCookies();
    const res = await RoomDAL.removeCoordinator(ctx, input);
    return { success: true, data: res };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to remove coordinator' };
  }
}

export async function activateRoomAction(roomId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const room = await RoomDAL.activateRoom(ctx, roomId);
    return { success: true, data: room };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to activate room' };
  }
}

export async function deactivateRoomAction(roomId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const room = await RoomDAL.deactivateRoom(ctx, roomId);
    return { success: true, data: room };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to deactivate room' };
  }
}

export async function getRoomAction(roomId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const room = await RoomDAL.getRoom(ctx, roomId);
    return { success: true, data: room };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to fetch room' };
  }
}

export async function listRoomsAction(eventId?: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const rooms = await RoomDAL.listRooms(ctx, eventId);
    return { success: true, data: rooms };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to list rooms' };
  }
}
