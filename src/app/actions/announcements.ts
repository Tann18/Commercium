'use server';

import { cookies } from 'next/headers';
import { SessionResolver } from '@/server/dal/session-resolver';
import {
  AnnouncementDAL,
  CreateAnnouncementInput,
  UpdateAnnouncementInput,
  ListAnnouncementsFilter,
} from '@/server/dal/announcement';

async function resolveSessionFromCookies() {
  const cookieStore = await cookies();
  const token = cookieStore.get('session_token')?.value;
  if (!token) {
    throw new Error('Unauthorized: Authentication required');
  }
  return await SessionResolver.resolveSession(token);
}

/**
 * Server Action: Creates an announcement draft (Coordinator or Admin)
 */
export async function createAnnouncementDraftAction(input: CreateAnnouncementInput) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AnnouncementDAL.createDraft(ctx, input);
    return {
      success: true,
      data: result,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to create announcement draft',
    };
  }
}

/**
 * Server Action: Updates an announcement draft
 */
export async function updateAnnouncementDraftAction(announcementId: string, input: UpdateAnnouncementInput) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AnnouncementDAL.updateDraft(ctx, announcementId, input);
    return {
      success: true,
      data: result,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to update announcement draft',
    };
  }
}

/**
 * Server Action: Publishes an announcement (Coordinator or Admin)
 */
export async function publishAnnouncementAction(
  announcementId: string,
  options?: { scheduledForUtc?: Date | string | null }
) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AnnouncementDAL.publishAnnouncement(ctx, announcementId, options);
    return {
      success: true,
      data: result,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to publish announcement',
    };
  }
}

/**
 * Server Action: Archives an announcement without deleting records
 */
export async function archiveAnnouncementAction(announcementId: string, reason?: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AnnouncementDAL.archiveAnnouncement(ctx, announcementId, reason);
    return {
      success: true,
      data: result,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to archive announcement',
    };
  }
}

/**
 * Server Action: Lists announcements for Coordinator or Admin
 */
export async function listCoordinatorAnnouncementsAction(filter?: ListAnnouncementsFilter) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AnnouncementDAL.listCoordinatorAnnouncements(ctx, filter);
    return {
      success: true,
      data: result,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to list announcements',
    };
  }
}

/**
 * Server Action: Lists announcements for authenticated Participant
 */
export async function listParticipantAnnouncementsAction(options?: { includeArchived?: boolean }) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AnnouncementDAL.listParticipantAnnouncements(ctx, options);
    return {
      success: true,
      data: result,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err.message || 'Failed to list participant announcements',
    };
  }
}
