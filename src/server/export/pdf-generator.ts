import PDFDocument from 'pdfkit';

export class PdfGenerator {
  /**
   * Helper that wraps PDFDocument in a Promise and resolves to Buffer with multi-page numbering
   */
  private static renderPdf(builder: (doc: PDFKit.PDFDocument) => void): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 40, size: 'A4', bufferPages: true });
      const chunks: Buffer[] = [];

      doc.on('data', (chunk) => chunks.push(chunk));
      doc.on('end', () => {
        try {
          resolve(Buffer.concat(chunks));
        } catch (e) {
          reject(e);
        }
      });
      doc.on('error', reject);

      try {
        builder(doc);

        // Apply page numbering & footer across all pages
        const range = doc.bufferedPageRange();
        for (let i = range.start; i < range.start + range.count; i++) {
          doc.switchToPage(i);
          doc
            .fontSize(8)
            .fillColor('#64748b')
            .text(
              `Commercium v2.0 Enterprise Audit Engine — Page ${i + 1} of ${range.count} | Generated: ${new Date().toISOString()}`,
              40,
              doc.page.height - 30,
              { align: 'center', width: doc.page.width - 80 }
            );
        }

        doc.end();
      } catch (err) {
        reject(err);
      }
    });
  }

  /**
   * Draws a standardized table with automatic page overflow handling
   */
  private static drawTable(
    doc: PDFKit.PDFDocument,
    options: {
      headers: string[];
      columnWidths: number[];
      rows: string[][];
      alignments?: Array<'left' | 'center' | 'right'>;
    }
  ) {
    const { headers, columnWidths, rows, alignments } = options;
    const startX = 40;
    const rowHeight = 20;
    const maxY = doc.page.height - 50;

    const renderHeader = () => {
      let currentX = startX;
      const y = doc.y;

      // Header background
      doc.rect(startX, y, columnWidths.reduce((a, b) => a + b, 0), rowHeight).fill('#1e293b');

      headers.forEach((header, idx) => {
        const width = columnWidths[idx];
        const align = alignments ? alignments[idx] : 'left';
        doc
          .fontSize(9)
          .font('Helvetica-Bold')
          .fillColor('#ffffff')
          .text(header, currentX + 4, y + 5, { width: width - 8, align });
        currentX += width;
      });

      doc.y = y + rowHeight;
    };

    renderHeader();

    rows.forEach((row, rowIndex) => {
      if (doc.y + rowHeight > maxY) {
        doc.addPage();
        renderHeader();
      }

      const y = doc.y;
      const totalWidth = columnWidths.reduce((a, b) => a + b, 0);

      // Alternating row background
      if (rowIndex % 2 === 1) {
        doc.rect(startX, y, totalWidth, rowHeight).fill('#f8fafc');
      }

      // Draw bottom cell border
      doc.rect(startX, y + rowHeight - 0.5, totalWidth, 0.5).fill('#e2e8f0');

      let currentX = startX;
      row.forEach((cell, idx) => {
        const width = columnWidths[idx];
        const align = alignments ? alignments[idx] : 'left';
        doc
          .fontSize(8.5)
          .font('Helvetica')
          .fillColor('#0f172a')
          .text(cell, currentX + 4, y + 5, { width: width - 8, align });
        currentX += width;
      });

      doc.y = y + rowHeight;
    });
  }

  /**
   * Generates a printable official results PDF report.
   */
  static async generateResultsPdf(params: {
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
  }): Promise<Buffer> {
    const { round, publicationStatus, publishedMeta, rankings } = params;

    return this.renderPdf((doc) => {
      // Document Title
      doc.fontSize(16).font('Helvetica-Bold').fillColor('#0284c7').text('COMMERCIUM v2.0 COMPETITION RESULTS');
      doc.fontSize(10).font('Helvetica').fillColor('#475569').text(`Room: ${round.roomName} | Round #${round.roundNumber}: ${round.title}`);
      doc.moveDown(0.6);

      // Publication Status Banner
      const isOfficial = publicationStatus.hasPublishedResults && !publicationStatus.isOutdated;
      const bannerBg = isOfficial ? '#064e3b' : publicationStatus.isOutdated ? '#7f1d1d' : '#78350f';
      const bannerFg = isOfficial ? '#a7f3d0' : publicationStatus.isOutdated ? '#fecaca' : '#fde68a';
      const bannerY = doc.y;

      doc.rect(40, bannerY, doc.page.width - 80, 32).fill(bannerBg);
      doc.fontSize(10).font('Helvetica-Bold').fillColor(bannerFg);

      if (isOfficial) {
        doc.text(
          `✓ OFFICIAL CERTIFIED RESULTS — Revision #${publicationStatus.latestPublishedRevision || 1}`,
          50,
          bannerY + 6
        );
        doc
          .fontSize(8)
          .font('Helvetica')
          .text(
            `Dual-Control Verification: Verified by ${publishedMeta?.verifiedBy || 'Principal 1'} | Published by ${publishedMeta?.publishedBy || 'Principal 2'}`,
            50,
            bannerY + 18
          );
      } else if (publicationStatus.isOutdated) {
        doc.text(
          '⚠ PROVISIONAL / INVALIDATED RESULTS — REVISION REQUIRED',
          50,
          bannerY + 6
        );
        doc
          .fontSize(8)
          .font('Helvetica')
          .text(
            publicationStatus.outdatedReason || 'Evaluations were modified after publication. A new publication revision is required.',
            50,
            bannerY + 18
          );
      } else {
        doc.text('⚠ PROVISIONAL DRAFT — NOT CERTIFIED FOR OFFICIAL RELEASE', 50, bannerY + 10);
      }

      doc.y = bannerY + 44;
      doc.moveDown(0.5);

      // Standings Table
      const headers = ['Rank', 'Team Code', 'Team Name', 'Evaluations', 'Final Score', 'Certification'];
      const columnWidths = [45, 80, 180, 65, 75, 70];
      const alignments: Array<'left' | 'center' | 'right'> = ['center', 'left', 'left', 'center', 'right', 'center'];

      const rows = rankings.map((r) => [
        `#${r.rank}`,
        r.teamCode,
        r.teamName,
        `${r.evaluationsCount}`,
        r.finalScore.toFixed(2),
        isOfficial ? 'OFFICIAL' : 'PROVISIONAL',
      ]);

      this.drawTable(doc, { headers, columnWidths, rows, alignments });
    });
  }

  /**
   * Generates a printable evaluation marking sheet PDF report.
   */
  static async generateEvaluationsPdf(params: {
    title: string;
    evaluations: Array<{
      id: string;
      roundNumber: number;
      roundTitle: string;
      teamCode: string;
      teamName: string;
      judgeName: string;
      status: string;
      totalScore: number | null;
      judgeFeedback: string | null;
      reopenedReason: string | null;
      criterionScores?: Array<{
        criterionName: string;
        maxMarks: number;
        weight: number;
        scoreAwarded: number;
      }>;
    }>;
    includeCriteria?: boolean;
  }): Promise<Buffer> {
    const { title, evaluations, includeCriteria } = params;

    return this.renderPdf((doc) => {
      doc.fontSize(16).font('Helvetica-Bold').fillColor('#0284c7').text('COMMERCIUM v2.0 EVALUATION DOSSIER');
      doc.fontSize(10).font('Helvetica').fillColor('#475569').text(`Scope: ${title} | Total Evaluations: ${evaluations.length}`);
      doc.moveDown(0.8);

      const headers = ['Round', 'Team Code', 'Team Name', 'Judge', 'Status', 'Score'];
      const columnWidths = [45, 80, 180, 100, 60, 50];
      const alignments: Array<'left' | 'center' | 'right'> = ['center', 'left', 'left', 'left', 'center', 'right'];

      const rows = evaluations.map((e) => [
        `#${e.roundNumber}`,
        e.teamCode,
        e.teamName,
        e.judgeName,
        e.status,
        e.totalScore !== null ? e.totalScore.toFixed(1) : '-',
      ]);

      this.drawTable(doc, { headers, columnWidths, rows, alignments });

      if (includeCriteria) {
        doc.addPage();
        doc.fontSize(14).font('Helvetica-Bold').fillColor('#0284c7').text('CRITERION-LEVEL RUBRIC BREAKDOWN');
        doc.moveDown(0.5);

        const cHeaders = ['Team Code', 'Judge', 'Criterion', 'Max Marks', 'Weight', 'Score'];
        const cWidths = [70, 100, 195, 50, 50, 50];
        const cAlign: Array<'left' | 'center' | 'right'> = ['left', 'left', 'left', 'center', 'center', 'right'];

        const cRows: string[][] = [];
        evaluations.forEach((e) => {
          if (e.criterionScores) {
            e.criterionScores.forEach((cs) => {
              cRows.push([
                e.teamCode,
                e.judgeName,
                cs.criterionName,
                `${cs.maxMarks}`,
                `${cs.weight}`,
                `${cs.scoreAwarded}`,
              ]);
            });
          }
        });

        this.drawTable(doc, { headers: cHeaders, columnWidths: cWidths, rows: cRows, alignments: cAlign });
      }
    });
  }

  /**
   * Generates a printable submissions activity report PDF.
   */
  static async generateSubmissionsPdf(params: {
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
      checksumSha256: string | null;
    }>;
  }): Promise<Buffer> {
    const { title, submissions } = params;

    return this.renderPdf((doc) => {
      doc.fontSize(16).font('Helvetica-Bold').fillColor('#0284c7').text('COMMERCIUM v2.0 SUBMISSION ROSTER');
      doc.fontSize(10).font('Helvetica').fillColor('#475569').text(`Scope: ${title} | Total Teams: ${submissions.length}`);
      doc.moveDown(0.8);

      const headers = ['Round', 'Team Code', 'Team Name', 'Version', 'Status', 'Submitted (UTC)', 'SHA-256'];
      const columnWidths = [45, 70, 140, 45, 65, 80, 70];
      const alignments: Array<'left' | 'center' | 'right'> = ['center', 'left', 'left', 'center', 'center', 'center', 'left'];

      const rows = submissions.map((s) => [
        `#${s.roundNumber}`,
        s.teamCode,
        s.teamName,
        s.currentVersionNumber !== null ? `v${s.currentVersionNumber}` : '-',
        s.status,
        s.submittedAtUtc ? s.submittedAtUtc.toISOString().substring(11, 19) : '-',
        s.checksumSha256 ? `${s.checksumSha256.substring(0, 8)}...` : '-',
      ]);

      this.drawTable(doc, { headers, columnWidths, rows, alignments });
    });
  }

  /**
   * Generates a printable operations overview briefing PDF.
   */
  static async generateOverviewPdf(params: {
    dashboard: {
      metrics: {
        totalUsers: number;
        totalTeams: number;
        totalRooms: number;
        activeRooms: number;
        totalRounds: number;
        totalSubmissions: number;
        totalEvaluations: number;
        deliverables?: { submitted: number; onTime: number; late: number; pendingAttempts: number; missing: number };
        evaluationsSummary?: { total: number; finalized: number; submitted: number; draft: number; reopened: number; recused: number };
      };
      rooms: Array<{
        name: string;
        isActive: boolean;
        coordinatorCount: number;
        teamCount: number;
        rounds: Array<{ title: string; status: string }>;
      }>;
      alerts?: Array<{ title: string; message: string; severity: string }>;
    };
  }): Promise<Buffer> {
    const { dashboard } = params;

    return this.renderPdf((doc) => {
      doc.fontSize(16).font('Helvetica-Bold').fillColor('#0284c7').text('COMMERCIUM v2.0 EXECUTIVE OPERATIONS BRIEFING');
      doc.fontSize(10).font('Helvetica').fillColor('#475569').text(`Generated: ${new Date().toISOString()} | Engine: PostgreSQL 16`);
      doc.moveDown(0.8);

      // Metrics Summary Grid
      doc.fontSize(12).font('Helvetica-Bold').fillColor('#1e293b').text('Key Platform Health Indicators');
      doc.moveDown(0.4);

      const mHeaders = ['Indicator', 'Total Count', 'Category', 'Operational Status'];
      const mWidths = [160, 100, 115, 140];
      const mAlign: Array<'left' | 'center' | 'right'> = ['left', 'center', 'left', 'left'];

      const mRows = [
        ['Event Rooms', `${dashboard.metrics.activeRooms} / ${dashboard.metrics.totalRooms} Active`, 'Infrastructure', dashboard.metrics.activeRooms > 0 ? 'Operational' : 'Idle'],
        ['Participating Teams', `${dashboard.metrics.totalTeams}`, 'Participation', 'Registered'],
        ['Platform Users', `${dashboard.metrics.totalUsers}`, 'Security & Access', 'Active Accounts'],
        ['Competition Rounds', `${dashboard.metrics.totalRounds}`, 'Curriculum', 'Configured'],
        ['Deliverables Received', `${dashboard.metrics.totalSubmissions}`, 'Submissions', `${dashboard.metrics.deliverables?.onTime || 0} On-Time, ${dashboard.metrics.deliverables?.late || 0} Late`],
        ['Evaluations Completed', `${dashboard.metrics.totalEvaluations}`, 'Scoring', `${dashboard.metrics.evaluationsSummary?.finalized || 0} Finalized, ${dashboard.metrics.evaluationsSummary?.reopened || 0} Reopened`],
      ];

      this.drawTable(doc, { headers: mHeaders, columnWidths: mWidths, rows: mRows, alignments: mAlign });
      doc.moveDown(1);

      // Room Breakdown
      doc.fontSize(12).font('Helvetica-Bold').fillColor('#1e293b').text('Room Operational Status & Staffing');
      doc.moveDown(0.4);

      const rHeaders = ['Room Name', 'Status', 'Coordinators', 'Teams', 'Rounds'];
      const rWidths = [160, 85, 100, 85, 85];
      const rAlign: Array<'left' | 'center' | 'right'> = ['left', 'center', 'center', 'center', 'center'];

      const rRows = dashboard.rooms.map((r) => [
        r.name,
        r.isActive ? 'ACTIVE' : 'INACTIVE',
        `${r.coordinatorCount}/2 ${r.coordinatorCount === 2 ? '(Staffed)' : '(Understaffed)'}`,
        `${r.teamCount}`,
        `${r.rounds.length}`,
      ]);

      this.drawTable(doc, { headers: rHeaders, columnWidths: rWidths, rows: rRows, alignments: rAlign });

      // Alerts if present
      if (dashboard.alerts && dashboard.alerts.length > 0) {
        doc.moveDown(1);
        doc.fontSize(12).font('Helvetica-Bold').fillColor('#991b1b').text('Active Operational Alerts');
        doc.moveDown(0.4);

        const aHeaders = ['Severity', 'Alert Title', 'Details'];
        const aWidths = [80, 155, 280];
        const aAlign: Array<'left' | 'center' | 'right'> = ['center', 'left', 'left'];

        const aRows = dashboard.alerts.map((a) => [
          a.severity.toUpperCase(),
          a.title,
          a.message,
        ]);

        this.drawTable(doc, { headers: aHeaders, columnWidths: aWidths, rows: aRows, alignments: aAlign });
      }
    });
  }
}
