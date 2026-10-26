'use server';

import { cookies } from 'next/headers';
import { SessionResolver } from '@/server/dal/session-resolver';
import { CaseDAL } from '@/server/dal/case';

async function resolveSessionFromCookies() {
  const cookieStore = await cookies();
  const token = cookieStore.get('session_token')?.value;
  if (!token) {
    throw new Error('Unauthorized: Authentication required');
  }
  return await SessionResolver.resolveSession(token);
}

function serializeCase(caseDoc: any) {
  if (!caseDoc) return caseDoc;
  return {
    ...caseDoc,
    fileSizeBytes: caseDoc.fileSizeBytes ? caseDoc.fileSizeBytes.toString() : '0',
  };
}

export async function uploadCaseDocumentAction(formData: FormData) {
  try {
    const ctx = await resolveSessionFromCookies();

    const roundId = formData.get('roundId') as string;
    const title = formData.get('title') as string;
    const scheduledReleaseUtc = formData.get('scheduledReleaseUtc') as string;
    const file = formData.get('file') as File;

    if (!roundId || !title || !scheduledReleaseUtc || !file) {
      return { success: false, error: 'roundId, title, scheduledReleaseUtc, and file are required' };
    }

    const arrayBuffer = await file.arrayBuffer();
    const fileBuffer = Buffer.from(arrayBuffer);

    const doc = await CaseDAL.uploadCaseDocument(ctx, {
      roundId,
      title,
      fileBuffer,
      fileName: file.name,
      mimeType: file.type || 'application/pdf',
      scheduledReleaseUtc: new Date(scheduledReleaseUtc),
    });

    return { success: true, data: serializeCase(doc) };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to upload case document' };
  }
}

export async function getCaseDocumentAction(caseDocumentId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const doc = await CaseDAL.getCaseDocument(ctx, caseDocumentId);
    return { success: true, data: serializeCase(doc) };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to fetch case document' };
  }
}

export async function listCaseDocumentsForRoundAction(roundId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const docs = await CaseDAL.listCaseDocumentsForRound(ctx, roundId);
    return { success: true, data: docs.map(serializeCase) };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to list case documents' };
  }
}

export async function getCaseDownloadUrlAction(caseDocumentId: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const res = await CaseDAL.getCaseDownloadUrl(ctx, caseDocumentId);
    return {
      success: true,
      data: {
        ...res,
        fileSizeBytes: res.fileSizeBytes ? res.fileSizeBytes.toString() : '0',
      },
    };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to generate download URL' };
  }
}

export async function revokeCaseDocumentAction(caseDocumentId: string, reason?: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const doc = await CaseDAL.revokeCaseDocument(ctx, caseDocumentId, reason);
    return { success: true, data: serializeCase(doc) };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to revoke case document' };
  }
}

export async function updateCaseScheduledReleaseAction(caseDocumentId: string, scheduledReleaseUtc: string) {
  try {
    const ctx = await resolveSessionFromCookies();
    const doc = await CaseDAL.updateScheduledRelease(ctx, caseDocumentId, new Date(scheduledReleaseUtc));
    return { success: true, data: serializeCase(doc) };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to update scheduled release' };
  }
}

export async function replaceCaseDocumentAction(formData: FormData) {
  try {
    const ctx = await resolveSessionFromCookies();

    const oldCaseDocumentId = formData.get('oldCaseDocumentId') as string;
    const title = formData.get('title') as string;
    const scheduledReleaseUtc = formData.get('scheduledReleaseUtc') as string;
    const file = formData.get('file') as File;
    const reason = (formData.get('reason') as string) || undefined;

    if (!oldCaseDocumentId || !title || !scheduledReleaseUtc || !file) {
      return { success: false, error: 'oldCaseDocumentId, title, scheduledReleaseUtc, and file are required' };
    }

    const arrayBuffer = await file.arrayBuffer();
    const fileBuffer = Buffer.from(arrayBuffer);

    const doc = await CaseDAL.replaceCaseDocument(ctx, {
      oldCaseDocumentId,
      title,
      fileBuffer,
      fileName: file.name,
      mimeType: file.type || 'application/pdf',
      scheduledReleaseUtc: new Date(scheduledReleaseUtc),
      reason,
    });

    return { success: true, data: serializeCase(doc) };
  } catch (err: any) {
    return { success: false, error: err.message || 'Failed to replace case document' };
  }
}
