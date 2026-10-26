'use server';

import { cookies } from 'next/headers';
import { SessionResolver } from '@/server/dal/session-resolver';
import {
  AdminDAL,
  ListUsersQuery,
  ListTeamsQuery,
  CreateTeamInput,
  UpdateTeamInput,
  AddTeamMemberInput,
  RemoveTeamMemberInput,
  ListAuditLogsQuery,
  CreateJudgeAccountInput,
  ResetJudgePasswordInput,
  AssignJudgeToRoundInput,
  ReplaceJudgeAssignmentInput,
  ReopenEvaluationInput,
  ListEvaluationsQuery,
} from '@/server/dal/admin';
import { AuthenticationError } from '@/server/dal/types';
import { Role, EvaluationStatus } from '@prisma/client';

async function resolveSessionFromCookies() {
  const cookieStore = await cookies();
  const token = cookieStore.get('session_token')?.value;
  if (!token) {
    throw new AuthenticationError('Unauthorized: Authentication required');
  }
  return await SessionResolver.resolveSession(token);
}

/**
 * Server Action: Lists users with role/status filters and bounded pagination.
 */
export async function listUsersAction(query?: ListUsersQuery) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.listUsers(ctx, query);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to list users' };
  }
}

/**
 * Server Action: Retrieves user details without sensitive credential fields.
 */
export async function getUserAction(userId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.getUser(ctx, userId);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to get user' };
  }
}

/**
 * Server Action: Updates user status (active/deactivated) and revokes sessions on deactivation.
 */
export async function updateUserStatusAction(userId: string, isActive: boolean) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.updateUserStatus(ctx, userId, isActive);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to update user status' };
  }
}

/**
 * Server Action: Updates user role and revokes sessions to enforce re-authentication.
 */
export async function updateUserRoleAction(userId: string, newRole: Role) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.updateUserRole(ctx, userId, newRole);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to update user role' };
  }
}

/**
 * Server Action: Lists teams with room and membership details.
 */
export async function listTeamsAction(query?: ListTeamsQuery) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.listTeams(ctx, query);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to list teams' };
  }
}

/**
 * Server Action: Retrieves single team detail.
 */
export async function getTeamAction(teamId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.getTeam(ctx, teamId);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to get team' };
  }
}

/**
 * Server Action: Creates a new team in an event room.
 */
export async function createTeamAction(input: CreateTeamInput) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.createTeam(ctx, input);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to create team' };
  }
}

/**
 * Server Action: Updates team attributes (name, institution, isArchived).
 */
export async function updateTeamAction(teamId: string, data: UpdateTeamInput) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.updateTeam(ctx, teamId, data);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to update team' };
  }
}

/**
 * Server Action: Adds a user to a team.
 */
export async function addTeamMemberAction(input: AddTeamMemberInput) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.addTeamMember(ctx, input);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to add team member' };
  }
}

/**
 * Server Action: Removes a user from a team.
 */
export async function removeTeamMemberAction(input: RemoveTeamMemberInput) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.removeTeamMember(ctx, input);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to remove team member' };
  }
}

/**
 * Server Action: Retrieves authoritative event oversight metrics and room/round breakdown.
 */
export async function getEventOverviewAction(eventId?: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.getEventOverview(ctx, eventId);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to get event overview' };
  }
}

/**
 * Server Action: Retrieves paginated audit logs.
 */
export async function listAuditLogsAction(query?: ListAuditLogsQuery) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.listAuditLogs(ctx, query);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to list audit logs' };
  }
}

/**
 * Server Action: Verifies the cryptographic integrity of the audit chain up to singleton head.
 */
export async function verifyAuditChainAction() {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.verifyAuditChain(ctx);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to verify audit chain' };
  }
}

/**
 * Server Action: Exports audit logs as formula-injection sanitized CSV text.
 */
export async function exportAuditLogsCsvAction(query?: { limit?: number; targetEntity?: string; action?: string }) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.exportAuditLogsCsv(ctx, query);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to export audit logs CSV' };
  }
}

/**
 * Server Action: Exports round results as formula-injection sanitized CSV text.
 */
export async function exportResultsCsvAction(roundId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.exportResultsCsv(ctx, roundId);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to export results CSV' };
  }
}

/**
 * Server Action: Exports teams as formula-injection sanitized CSV text.
 */
export async function exportTeamsCsvAction(roomId?: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.exportTeamsCsv(ctx, roomId);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to export teams CSV' };
  }
}

/**
 * Server Action: Creates an individual judge account with temporary credentials (Admin only)
 */
export async function createJudgeAccountAction(input: CreateJudgeAccountInput) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.createJudgeAccount(ctx, input);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to create judge account' };
  }
}

/**
 * Server Action: Resets a judge's credentials and returns a new temporary password (Admin only)
 */
export async function resetJudgePasswordAction(input: ResetJudgePasswordInput) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.resetJudgePassword(ctx, input);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to reset judge password' };
  }
}

/**
 * Server Action: Assigns a judge to a round with optional weight and team scoping
 */
export async function assignJudgeToRoundAction(input: AssignJudgeToRoundInput) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.assignJudgeToRound(ctx, input);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to assign judge to round' };
  }
}

/**
 * Server Action: Removes a judge assignment from a round
 */
export async function removeJudgeAssignmentAction(assignmentId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.removeJudgeAssignment(ctx, assignmentId);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to remove judge assignment' };
  }
}

/**
 * Server Action: Replaces a judge assignment with a new judge
 */
export async function replaceJudgeAssignmentAction(input: ReplaceJudgeAssignmentInput) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.replaceJudgeAssignment(ctx, input);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to replace judge assignment' };
  }
}

/**
 * Server Action: Lists active judges (Admin and Coordinator)
 */
export async function listJudgesAction() {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.listJudges(ctx);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to list judges' };
  }
}

/**
 * Server Action: Lists judge assignments for a round
 */
export async function listRoundJudgeAssignmentsAction(roundId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.listRoundJudgeAssignments(ctx, roundId);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to list judge assignments' };
  }
}

/**
 * Server Action: Reopens a finalized or submitted evaluation for administrative correction
 */
export async function reopenEvaluationAction(input: ReopenEvaluationInput) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.reopenEvaluation(ctx, input);
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to reopen evaluation' };
  }
}

/**
 * Server Action: Lists evaluations for a round or team
 */
export async function listEvaluationsAction(query?: ListEvaluationsQuery) {
  try {
    const ctx = await resolveSessionFromCookies();
    const result = await AdminDAL.listEvaluations(ctx, query || {});
    return { success: true, data: result };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to list evaluations' };
  }
}
