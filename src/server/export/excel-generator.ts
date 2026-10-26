import ExcelJS from 'exceljs';
import { sanitizeCellValue } from './types';

export class ExcelGenerator {
  /**
   * Helper to style a worksheet header row
   */
  private static styleHeaderRow(row: ExcelJS.Row, bgArgb: string = 'FF1E293B', fgArgb: string = 'FFFFFFFF') {
    row.font = { bold: true, color: { argb: fgArgb }, size: 11 };
    row.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: bgArgb },
    };
    row.alignment = { vertical: 'middle', horizontal: 'left' };
    row.height = 24;
  }

  /**
   * Generates a structured .xlsx workbook for round results and standings.
   */
  static async generateResultsWorkbook(params: {
    round: { id: string; roundNumber: number; title: string; roomName: string };
    publicationStatus: {
      hasPublishedResults: boolean;
      latestPublishedRevision: number | null;
      publishedAtUtc: Date | null;
      isOutdated: boolean;
      outdatedReason: string | null;
    };
    publishedMeta?: {
      verifiedBy?: string;
      publishedBy?: string;
    } | null;
    rankings: Array<{
      rank: number;
      teamCode: string;
      teamName: string;
      finalScore: number;
      evaluationsCount: number;
    }>;
    scoringRule?: {
      rubricName: string;
      criterionAggregation: string;
      judgeAggregation: string;
      tieBreakerPolicy: string;
      requiredJudgeCount: number;
      criteria: Array<{ name: string; maxMarks: number; weight: number; description?: string | null }>;
    } | null;
  }): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Commercium v2.0';
    workbook.created = new Date();

    const { round, publicationStatus, publishedMeta, rankings, scoringRule } = params;

    // Determine status badge
    let statusLabel = 'PROVISIONAL DRAFT (UNPUBLISHED)';
    if (publicationStatus.hasPublishedResults) {
      if (publicationStatus.isOutdated) {
        statusLabel = `PROVISIONAL (OUTDATED - REVISION REQUIRED: ${publicationStatus.outdatedReason || 'Evaluations modified after publication'})`;
      } else {
        statusLabel = `OFFICIAL CERTIFIED RESULTS (Revision #${publicationStatus.latestPublishedRevision || 1})`;
      }
    }

    // -------------------------------------------------------------
    // SHEET 1: Standings & Results
    // -------------------------------------------------------------
    const standingsSheet = workbook.addWorksheet('Results & Standings');

    // Title Block
    standingsSheet.addRow(['COMMERCIUM v2.0 — COMPETITION STANDINGS']);
    standingsSheet.getRow(1).font = { bold: true, size: 14, color: { argb: 'FF0284C7' } };

    standingsSheet.addRow([`Room: ${round.roomName} | Round #${round.roundNumber}: ${round.title}`]);
    standingsSheet.getRow(2).font = { italic: true, size: 11, color: { argb: 'FF475569' } };

    standingsSheet.addRow([`Publication Status: ${statusLabel}`]);
    standingsSheet.getRow(3).font = {
      bold: true,
      size: 11,
      color: {
        argb: publicationStatus.hasPublishedResults && !publicationStatus.isOutdated ? 'FF059669' : 'FFDC2626',
      },
    };

    if (publishedMeta?.verifiedBy || publishedMeta?.publishedBy) {
      standingsSheet.addRow([
        `Dual-Control Sign-off: Verified by ${publishedMeta.verifiedBy || 'Principal 1'} | Published by ${publishedMeta.publishedBy || 'Principal 2'}`,
      ]);
      standingsSheet.getRow(4).font = { size: 10, color: { argb: 'FF64748B' } };
    }

    standingsSheet.addRow([]); // Blank line

    // Table Header
    const tableHeaderRowIndex = standingsSheet.rowCount + 1;
    const headerRow = standingsSheet.addRow([
      'Rank',
      'Team Code',
      'Team Name',
      'Evaluations Count',
      'Final Score',
      'Certification Status',
    ]);
    this.styleHeaderRow(headerRow);

    // Populate data
    for (const r of rankings) {
      const dataRow = standingsSheet.addRow([
        r.rank,
        sanitizeCellValue(r.teamCode),
        sanitizeCellValue(r.teamName),
        r.evaluationsCount,
        Number(r.finalScore.toFixed(2)),
        publicationStatus.hasPublishedResults && !publicationStatus.isOutdated ? 'OFFICIAL' : 'PROVISIONAL',
      ]);
      dataRow.getCell(1).alignment = { horizontal: 'center' };
      dataRow.getCell(4).alignment = { horizontal: 'center' };
      dataRow.getCell(5).numFmt = '#,##0.00';
    }

    // Adjust column widths
    standingsSheet.columns = [
      { width: 10 },
      { width: 18 },
      { width: 32 },
      { width: 18 },
      { width: 16 },
      { width: 24 },
    ];

    // -------------------------------------------------------------
    // SHEET 2: Scoring Methodology & Rubric
    // -------------------------------------------------------------
    if (scoringRule) {
      const rubricSheet = workbook.addWorksheet('Scoring Rubric & Rules');

      rubricSheet.addRow(['SCORING METHODOLOGY & RUBRIC CONFIGURATION']);
      rubricSheet.getRow(1).font = { bold: true, size: 13, color: { argb: 'FF0284C7' } };
      rubricSheet.addRow([]);

      rubricSheet.addRow(['Rubric Name', sanitizeCellValue(scoringRule.rubricName)]);
      rubricSheet.addRow(['Criterion Aggregation', scoringRule.criterionAggregation]);
      rubricSheet.addRow(['Judge Aggregation', scoringRule.judgeAggregation]);
      rubricSheet.addRow(['Tie Breaker Policy', scoringRule.tieBreakerPolicy]);
      rubricSheet.addRow(['Required Quorum (Judges)', scoringRule.requiredJudgeCount]);

      for (let i = 3; i <= 7; i++) {
        rubricSheet.getRow(i).getCell(1).font = { bold: true };
      }

      rubricSheet.addRow([]);
      const critHeader = rubricSheet.addRow(['Criterion Name', 'Max Marks', 'Weight', 'Description']);
      this.styleHeaderRow(critHeader);

      for (const c of scoringRule.criteria) {
        rubricSheet.addRow([
          sanitizeCellValue(c.name),
          c.maxMarks,
          c.weight,
          sanitizeCellValue(c.description || '-'),
        ]);
      }

      rubricSheet.columns = [{ width: 24 }, { width: 14 }, { width: 12 }, { width: 45 }];
    }

    const uint8 = await workbook.xlsx.writeBuffer();
    return Buffer.from(uint8);
  }

  /**
   * Generates a structured .xlsx workbook for evaluation marking sheets.
   */
  static async generateEvaluationsWorkbook(params: {
    title: string;
    evaluations: Array<{
      id: string;
      roundNumber: number;
      roundTitle: string;
      teamCode: string;
      teamName: string;
      judgeUsername: string;
      judgeName: string;
      status: string;
      totalScore: number | null;
      judgeFeedback: string | null;
      reopenedReason: string | null;
      finalizedAtUtc: Date | null;
      criterionScores?: Array<{
        criterionName: string;
        maxMarks: number;
        weight: number;
        scoreAwarded: number;
        notes?: string | null;
      }>;
    }>;
    includeCriteria?: boolean;
  }): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Commercium v2.0';
    workbook.created = new Date();

    const { title, evaluations, includeCriteria } = params;

    // -------------------------------------------------------------
    // SHEET 1: Evaluation Summary
    // -------------------------------------------------------------
    const summarySheet = workbook.addWorksheet('Evaluations Summary');

    summarySheet.addRow(['COMMERCIUM v2.0 — EVALUATION & MARKING DOSSIER']);
    summarySheet.getRow(1).font = { bold: true, size: 14, color: { argb: 'FF0284C7' } };
    summarySheet.addRow([`Scope: ${title} | Total Records: ${evaluations.length}`]);
    summarySheet.getRow(2).font = { italic: true, size: 10, color: { argb: 'FF64748B' } };
    summarySheet.addRow([]);

    const header = summarySheet.addRow([
      'Evaluation ID',
      'Round #',
      'Round Title',
      'Team Code',
      'Team Name',
      'Judge Username',
      'Judge Name',
      'Status',
      'Total Score',
      'Feedback / Remarks',
      'Reopened Reason',
      'Finalized At (UTC)',
    ]);
    this.styleHeaderRow(header);

    for (const e of evaluations) {
      summarySheet.addRow([
        sanitizeCellValue(e.id),
        e.roundNumber,
        sanitizeCellValue(e.roundTitle),
        sanitizeCellValue(e.teamCode),
        sanitizeCellValue(e.teamName),
        sanitizeCellValue(e.judgeUsername),
        sanitizeCellValue(e.judgeName),
        e.status,
        e.totalScore !== null ? Number(e.totalScore.toFixed(2)) : null,
        sanitizeCellValue(e.judgeFeedback || ''),
        sanitizeCellValue(e.reopenedReason || ''),
        e.finalizedAtUtc ? e.finalizedAtUtc.toISOString() : '-',
      ]);
    }

    summarySheet.columns = [
      { width: 22 },
      { width: 10 },
      { width: 24 },
      { width: 16 },
      { width: 28 },
      { width: 18 },
      { width: 22 },
      { width: 14 },
      { width: 14 },
      { width: 35 },
      { width: 30 },
      { width: 22 },
    ];

    // -------------------------------------------------------------
    // SHEET 2: Criterion-Level Breakdown (Optional)
    // -------------------------------------------------------------
    if (includeCriteria) {
      const critSheet = workbook.addWorksheet('Criterion Breakdown');

      critSheet.addRow(['CRITERION-LEVEL MARKS & RUBRIC SCORES']);
      critSheet.getRow(1).font = { bold: true, size: 13, color: { argb: 'FF0284C7' } };
      critSheet.addRow([]);

      const cHeader = critSheet.addRow([
        'Evaluation ID',
        'Team Code',
        'Team Name',
        'Judge Name',
        'Criterion Name',
        'Max Marks',
        'Weight',
        'Awarded Marks',
        'Judge Notes',
      ]);
      this.styleHeaderRow(cHeader);

      for (const e of evaluations) {
        if (e.criterionScores && e.criterionScores.length > 0) {
          for (const cs of e.criterionScores) {
            critSheet.addRow([
              sanitizeCellValue(e.id),
              sanitizeCellValue(e.teamCode),
              sanitizeCellValue(e.teamName),
              sanitizeCellValue(e.judgeName),
              sanitizeCellValue(cs.criterionName),
              cs.maxMarks,
              cs.weight,
              cs.scoreAwarded,
              sanitizeCellValue(cs.notes || ''),
            ]);
          }
        }
      }

      critSheet.columns = [
        { width: 20 },
        { width: 16 },
        { width: 26 },
        { width: 20 },
        { width: 24 },
        { width: 12 },
        { width: 10 },
        { width: 14 },
        { width: 35 },
      ];
    }

    const uint8 = await workbook.xlsx.writeBuffer();
    return Buffer.from(uint8);
  }

  /**
   * Generates a structured .xlsx workbook for submissions and version history.
   */
  static async generateSubmissionsWorkbook(params: {
    title: string;
    submissions: Array<{
      teamCode: string;
      teamName: string;
      roomName: string;
      roundNumber: number;
      roundTitle: string;
      currentVersionNumber: number | null;
      status: 'ACCEPTED' | 'LATE' | 'MISSING';
      submittedAtUtc: Date | null;
      fileName: string | null;
      fileSizeBytes: bigint | null;
      checksumSha256: string | null;
    }>;
    versionsHistory?: Array<{
      teamCode: string;
      teamName: string;
      roundNumber: number;
      versionNumber: number;
      status: string;
      isLate: boolean;
      fileSizeBytes: bigint;
      checksumSha256: string;
      createdAtUtc: Date;
    }>;
  }): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Commercium v2.0';
    workbook.created = new Date();

    const { title, submissions, versionsHistory } = params;

    // -------------------------------------------------------------
    // SHEET 1: Current Deliverables
    // -------------------------------------------------------------
    const currentSheet = workbook.addWorksheet('Current Deliverables');

    currentSheet.addRow(['COMMERCIUM v2.0 — SUBMISSION TRACKER']);
    currentSheet.getRow(1).font = { bold: true, size: 14, color: { argb: 'FF0284C7' } };
    currentSheet.addRow([`Scope: ${title} | Total Teams: ${submissions.length}`]);
    currentSheet.getRow(2).font = { italic: true, size: 10, color: { argb: 'FF64748B' } };
    currentSheet.addRow([]);

    const header = currentSheet.addRow([
      'Team Code',
      'Team Name',
      'Room',
      'Round #',
      'Round Title',
      'Version #',
      'Deliverable Status',
      'Submitted At (UTC)',
      'File Name',
      'File Size (Bytes)',
      'File Size (MB)',
      'SHA-256 Checksum',
    ]);
    this.styleHeaderRow(header);

    for (const s of submissions) {
      const sizeMb = s.fileSizeBytes ? (Number(s.fileSizeBytes) / (1024 * 1024)).toFixed(2) : '-';
      currentSheet.addRow([
        sanitizeCellValue(s.teamCode),
        sanitizeCellValue(s.teamName),
        sanitizeCellValue(s.roomName),
        s.roundNumber,
        sanitizeCellValue(s.roundTitle),
        s.currentVersionNumber !== null ? `v${s.currentVersionNumber}` : 'None',
        s.status,
        s.submittedAtUtc ? s.submittedAtUtc.toISOString() : '-',
        sanitizeCellValue(s.fileName || '-'),
        s.fileSizeBytes !== null ? Number(s.fileSizeBytes) : '-',
        sizeMb,
        sanitizeCellValue(s.checksumSha256 || '-'),
      ]);
    }

    currentSheet.columns = [
      { width: 16 },
      { width: 28 },
      { width: 20 },
      { width: 10 },
      { width: 24 },
      { width: 12 },
      { width: 18 },
      { width: 22 },
      { width: 28 },
      { width: 16 },
      { width: 14 },
      { width: 35 },
    ];

    // -------------------------------------------------------------
    // SHEET 2: Full Version History (Optional)
    // -------------------------------------------------------------
    if (versionsHistory && versionsHistory.length > 0) {
      const historySheet = workbook.addWorksheet('Version Audit History');

      historySheet.addRow(['FULL SUBMISSION VERSION AUDIT TRAIL']);
      historySheet.getRow(1).font = { bold: true, size: 13, color: { argb: 'FF0284C7' } };
      historySheet.addRow([]);

      const hHeader = historySheet.addRow([
        'Team Code',
        'Team Name',
        'Round #',
        'Version #',
        'Status',
        'Is Late',
        'Size (Bytes)',
        'SHA-256 Fingerprint',
        'Committed At (UTC)',
      ]);
      this.styleHeaderRow(hHeader);

      for (const v of versionsHistory) {
        historySheet.addRow([
          sanitizeCellValue(v.teamCode),
          sanitizeCellValue(v.teamName),
          v.roundNumber,
          `v${v.versionNumber}`,
          v.status,
          v.isLate ? 'YES' : 'NO',
          Number(v.fileSizeBytes),
          sanitizeCellValue(v.checksumSha256),
          v.createdAtUtc.toISOString(),
        ]);
      }

      historySheet.columns = [
        { width: 16 },
        { width: 28 },
        { width: 10 },
        { width: 12 },
        { width: 16 },
        { width: 10 },
        { width: 16 },
        { width: 35 },
        { width: 22 },
      ];
    }

    const uint8 = await workbook.xlsx.writeBuffer();
    return Buffer.from(uint8);
  }

  /**
   * Generates a structured .xlsx workbook for platform-wide operations overview.
   */
  static async generateOverviewWorkbook(params: {
    dashboard: {
      metrics: {
        totalUsers: number;
        totalTeams: number;
        totalRooms: number;
        activeRooms: number;
        totalRounds: number;
        totalSubmissions: number;
        totalEvaluations: number;
        usersByRole?: { admin: number; coordinator: number; judge: number; participant: number };
        deliverables?: { submitted: number; onTime: number; late: number; pendingAttempts: number; missing: number };
        evaluationsSummary?: { total: number; finalized: number; submitted: number; draft: number; reopened: number; recused: number };
      };
      rooms: Array<{
        id: string;
        name: string;
        isActive: boolean;
        isArchived: boolean;
        coordinatorCount: number;
        teamCount: number;
        coordinators: Array<{ fullName: string; username: string }>;
        rounds: Array<{
          id: string;
          roundNumber: number;
          title: string;
          status: string;
          judgeCount: number;
          latestPublicationStatus: string;
        }>;
      }>;
      alerts?: Array<{ title: string; message: string; severity: string }>;
    };
  }): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'Commercium v2.0';
    workbook.created = new Date();

    const { dashboard } = params;

    // -------------------------------------------------------------
    // SHEET 1: Executive Metrics
    // -------------------------------------------------------------
    const metricsSheet = workbook.addWorksheet('Executive Overview');

    metricsSheet.addRow(['COMMERCIUM v2.0 — PLATFORM OPERATIONS BRIEFING']);
    metricsSheet.getRow(1).font = { bold: true, size: 14, color: { argb: 'FF0284C7' } };
    metricsSheet.addRow([`Report Generated: ${new Date().toISOString()} | Engine: PostgreSQL 16`]);
    metricsSheet.getRow(2).font = { italic: true, size: 10, color: { argb: 'FF64748B' } };
    metricsSheet.addRow([]);

    metricsSheet.addRow(['Metric Category', 'Key Indicator', 'Count / Value']);
    this.styleHeaderRow(metricsSheet.getRow(4));

    metricsSheet.addRow(['Infrastructure', 'Total Event Rooms', dashboard.metrics.totalRooms]);
    metricsSheet.addRow(['Infrastructure', 'Active Operational Rooms', dashboard.metrics.activeRooms]);
    metricsSheet.addRow(['Participation', 'Registered Teams', dashboard.metrics.totalTeams]);
    metricsSheet.addRow(['Participation', 'Total Platform Users', dashboard.metrics.totalUsers]);
    metricsSheet.addRow(['Competition', 'Total Competition Rounds', dashboard.metrics.totalRounds]);
    metricsSheet.addRow(['Deliverables', 'Active Team Submissions', dashboard.metrics.totalSubmissions]);
    metricsSheet.addRow(['Deliverables', 'On-Time Deliverables', dashboard.metrics.deliverables?.onTime ?? '-']);
    metricsSheet.addRow(['Deliverables', 'Late Deliverables', dashboard.metrics.deliverables?.late ?? '-']);
    metricsSheet.addRow(['Deliverables', 'Pending In-Flight Uploads', dashboard.metrics.deliverables?.pendingAttempts ?? '-']);
    metricsSheet.addRow(['Deliverables', 'Missing Expected Submissions', dashboard.metrics.deliverables?.missing ?? '-']);
    metricsSheet.addRow(['Scoring', 'Total Evaluations', dashboard.metrics.totalEvaluations]);
    metricsSheet.addRow(['Scoring', 'Finalized Evaluations', dashboard.metrics.evaluationsSummary?.finalized ?? '-']);
    metricsSheet.addRow(['Scoring', 'Reopened for Correction', dashboard.metrics.evaluationsSummary?.reopened ?? '-']);
    metricsSheet.addRow(['Scoring', 'Recused Evaluations', dashboard.metrics.evaluationsSummary?.recused ?? '-']);

    metricsSheet.columns = [{ width: 22 }, { width: 32 }, { width: 18 }];

    // -------------------------------------------------------------
    // SHEET 2: Room Operational Status
    // -------------------------------------------------------------
    const roomsSheet = workbook.addWorksheet('Rooms & Staffing');
    const rHeader = roomsSheet.addRow([
      'Room Name',
      'Active Status',
      'Archived Status',
      'Teams Assigned',
      'Coordinators (Max 2)',
      'Staffing Compliance',
      'Assigned Coordinators List',
      'Rounds Count',
    ]);
    this.styleHeaderRow(rHeader);

    for (const r of dashboard.rooms) {
      roomsSheet.addRow([
        sanitizeCellValue(r.name),
        r.isActive ? 'ACTIVE' : 'INACTIVE',
        r.isArchived ? 'ARCHIVED' : 'NORMAL',
        r.teamCount,
        `${r.coordinatorCount}/2`,
        r.coordinatorCount === 2 ? 'COMPLIANT' : 'UNDERSTAFFED',
        sanitizeCellValue(r.coordinators.map((c) => `${c.fullName} (@${c.username})`).join(', ') || 'None'),
        r.rounds.length,
      ]);
    }

    roomsSheet.columns = [
      { width: 24 },
      { width: 14 },
      { width: 16 },
      { width: 14 },
      { width: 22 },
      { width: 22 },
      { width: 40 },
      { width: 14 },
    ];

    // -------------------------------------------------------------
    // SHEET 3: Operational Alerts (if any)
    // -------------------------------------------------------------
    if (dashboard.alerts && dashboard.alerts.length > 0) {
      const alertSheet = workbook.addWorksheet('Operational Alerts');
      const aHeader = alertSheet.addRow(['Severity', 'Alert Title', 'Description / Action Required']);
      this.styleHeaderRow(aHeader, 'FF991B1B');

      for (const a of dashboard.alerts) {
        alertSheet.addRow([a.severity.toUpperCase(), sanitizeCellValue(a.title), sanitizeCellValue(a.message)]);
      }

      alertSheet.columns = [{ width: 14 }, { width: 32 }, { width: 55 }];
    }

    const uint8 = await workbook.xlsx.writeBuffer();
    return Buffer.from(uint8);
  }
}
