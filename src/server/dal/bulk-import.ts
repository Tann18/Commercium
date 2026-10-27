import crypto from 'crypto';
import ExcelJS from 'exceljs';
import { prisma } from '../db/client';
import { CredentialService } from '../auth/credentials';
import { SessionContext, AuthorizationError, ValidationError } from './types';
import { Role } from '@prisma/client';

export interface BulkImportRow {
  teamCode: string;
  teamName: string;
  participantName: string;
  username: string;
  roomName: string;
  institution?: string;
}

export interface BulkImportResult {
  success: boolean;
  dryRun: boolean;
  totalRows: number;
  teamsCreated: number;
  usersCreated: number;
  membersCreated: number;
  errors: Array<{ row: number; error: string }>;
  credentials: Array<{
    teamCode: string;
    teamName: string;
    roomName: string;
    participantName: string;
    username: string;
    temporaryPassword: string;
  }>;
}

export class BulkImportDAL {
  /**
   * Generates a human-readable, cryptographically strong temporary password
   * e.g. "Commercium#8429!x"
   */
  static generateTemporaryPassword(): string {
    const chars = 'abcdefghjkmnpqrstuvwxyz';
    const nums = '23456789';
    let suffix = '';
    const randomBytes = crypto.randomBytes(4);
    for (let i = 0; i < 3; i++) {
      suffix += chars[randomBytes[i] % chars.length];
    }
    const numPart = (randomBytes.readUInt16BE(2) % 9000) + 1000;
    return `Mice@${numPart}${suffix}`;
  }

  /**
   * Parses CSV or Excel buffer into structured row objects
   */
  static async parseSpreadsheetBuffer(buffer: Buffer): Promise<BulkImportRow[]> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as any);
    const worksheet = workbook.worksheets[0];
    if (!worksheet) {
      throw new ValidationError('Uploaded workbook contains no worksheets');
    }

    const rows: BulkImportRow[] = [];
    let headerMap: Record<string, number> = {};

    worksheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) {
        row.eachCell((cell, colNumber) => {
          const val = cell.value ? String(cell.value).trim().toLowerCase() : '';
          if (val.includes('team code') || val === 'code') headerMap['teamCode'] = colNumber;
          else if (val.includes('team name') || val === 'team') headerMap['teamName'] = colNumber;
          else if (val.includes('participant') || val.includes('full name') || val === 'name') headerMap['participantName'] = colNumber;
          else if (val.includes('user') || val.includes('email')) headerMap['username'] = colNumber;
          else if (val.includes('room')) headerMap['roomName'] = colNumber;
          else if (val.includes('inst') || val.includes('college')) headerMap['institution'] = colNumber;
        });
        return;
      }

      const getCellStr = (colIdx?: number) => {
        if (!colIdx) return '';
        const val = row.getCell(colIdx).value;
        if (!val) return '';
        if (typeof val === 'object' && 'text' in val) return String(val.text).trim();
        return String(val).trim();
      };

      const teamCode = getCellStr(headerMap['teamCode'] || 1);
      const teamName = getCellStr(headerMap['teamName'] || 2);
      const participantName = getCellStr(headerMap['participantName'] || 3);
      const username = getCellStr(headerMap['username'] || 4);
      const roomName = getCellStr(headerMap['roomName'] || 5);
      const institution = getCellStr(headerMap['institution'] || 6);

      if (teamCode || username || participantName) {
        rows.push({
          teamCode,
          teamName: teamName || `Team ${teamCode}`,
          participantName: participantName || username,
          username: username.toLowerCase(),
          roomName: roomName || 'General Room',
          institution: institution || undefined,
        });
      }
    });

    return rows;
  }

  /**
   * Executes bulk import of participant accounts and teams
   */
  static async importParticipants(
    ctx: SessionContext,
    rows: BulkImportRow[],
    dryRun = false
  ): Promise<BulkImportResult> {
    if (ctx.user.role !== Role.ADMIN) {
      throw new AuthorizationError('Only administrators can perform bulk participant account provisioning');
    }

    if (!rows || rows.length === 0) {
      throw new ValidationError('No participant rows provided for bulk import');
    }

    const errors: Array<{ row: number; error: string }> = [];
    const validRows: BulkImportRow[] = [];

    // Pre-validate rows
    rows.forEach((row, idx) => {
      const rowNum = idx + 2; // header is row 1
      if (!row.teamCode) {
        errors.push({ row: rowNum, error: 'Team Code is required' });
        return;
      }
      if (!row.username) {
        errors.push({ row: rowNum, error: 'Username or Email is required' });
        return;
      }
      validRows.push(row);
    });

    const credentials: Array<{
      teamCode: string;
      teamName: string;
      roomName: string;
      participantName: string;
      username: string;
      temporaryPassword: string;
    }> = [];

    // If dryRun, return immediately with verification count
    if (dryRun) {
      return {
        success: errors.length === 0,
        dryRun: true,
        totalRows: rows.length,
        teamsCreated: new Set(validRows.map((r) => r.teamCode)).size,
        usersCreated: validRows.length,
        membersCreated: validRows.length,
        errors,
        credentials: [],
      };
    }

    let teamsCreated = 0;
    let usersCreated = 0;
    let membersCreated = 0;

    // Get default event
    const defaultEvent = await prisma.event.findFirst({
      orderBy: { createdAtUtc: 'asc' },
    });

    if (!defaultEvent) {
      throw new ValidationError('No active event found to attach imported teams');
    }

    // Process each row
    for (let i = 0; i < validRows.length; i++) {
      const row = validRows[i];
      const tempPass = this.generateTemporaryPassword();
      const passwordHash = await CredentialService.hashPassword(tempPass);

      try {
        // Resolve or create Room
        let room = await prisma.eventRoom.findFirst({
          where: {
            eventId: defaultEvent.id,
            name: { equals: row.roomName, mode: 'insensitive' },
          },
        });

        if (!room) {
          room = await prisma.eventRoom.create({
            data: {
              eventId: defaultEvent.id,
              name: row.roomName,
              isActive: true,
            },
          });
        }

        // Resolve or create Team
        let team = await prisma.team.findUnique({
          where: { teamCode: row.teamCode },
        });

        if (!team) {
          team = await prisma.team.create({
            data: {
              roomId: room.id,
              teamCode: row.teamCode,
              teamName: row.teamName,
              institution: row.institution || null,
            },
          });
          teamsCreated++;
        }

        // Resolve or create User
        let user = await prisma.user.findUnique({
          where: { username: row.username },
        });

        if (!user) {
          user = await prisma.user.create({
            data: {
              username: row.username,
              passwordHash,
              fullName: row.participantName,
              role: Role.PARTICIPANT,
              isActive: true,
            },
          });
          usersCreated++;
        }

        // Link User to Team
        const existingMember = await prisma.teamMember.findFirst({
          where: {
            teamId: team.id,
            userId: user.id,
          },
        });

        if (!existingMember) {
          await prisma.teamMember.create({
            data: {
              teamId: team.id,
              userId: user.id,
            },
          });
          membersCreated++;
        }

        credentials.push({
          teamCode: row.teamCode,
          teamName: row.teamName,
          roomName: room.name,
          participantName: row.participantName,
          username: row.username,
          temporaryPassword: tempPass,
        });
      } catch (err: any) {
        errors.push({ row: i + 2, error: err.message || 'Failed to process row' });
      }
    }

    return {
      success: errors.length === 0,
      dryRun: false,
      totalRows: rows.length,
      teamsCreated,
      usersCreated,
      membersCreated,
      errors,
      credentials,
    };
  }

  /**
   * Generates a styled Excel workbook buffer containing newly generated participant credentials
   */
  static async generateCredentialWorkbookBuffer(
    credentials: Array<{
      teamCode: string;
      teamName: string;
      roomName: string;
      participantName: string;
      username: string;
      temporaryPassword: string;
    }>
  ): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'MICFE Commercium 3.0 Platform';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet('Participant Credentials', {
      views: [{ showGridLines: true }],
    });

    // Header styling
    sheet.columns = [
      { header: 'Team Code', key: 'teamCode', width: 14 },
      { header: 'Team Name', key: 'teamName', width: 24 },
      { header: 'Assigned Room', key: 'roomName', width: 18 },
      { header: 'Participant Name', key: 'participantName', width: 26 },
      { header: 'Username / Email', key: 'username', width: 30 },
      { header: 'Temporary Password', key: 'temporaryPassword', width: 22 },
      { header: 'Verification Status', key: 'status', width: 20 },
    ];

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1E293B' },
    };
    headerRow.height = 24;

    credentials.forEach((c) => {
      const row = sheet.addRow({
        teamCode: c.teamCode,
        teamName: c.teamName,
        roomName: c.roomName,
        participantName: c.participantName,
        username: c.username,
        temporaryPassword: c.temporaryPassword,
        status: 'Provisioned / Awaiting Desk Check-in',
      });
      row.height = 20;
    });

    return Buffer.from(await workbook.xlsx.writeBuffer());
  }
}
