import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  AlignmentType,
  BorderStyle,
  Document,
  ImageRun,
  Packer,
  PageBreak,
  PageOrientation,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import {
  AnnualFacultyTableSummary,
  AnnualSeatingReportData,
  AnnualSectionShare,
  AnnualStudentTableSummary,
  formatLibraryHours,
  formatStatDecimal,
} from './annualSeatingReport';

const CJC_HEADER_ASPECT = 98 / 1024;

function sanitizeFileSlug(label: string): string {
  return label
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

async function loadHeaderBannerAssets(): Promise<{ dataUrl: string; bytes: Uint8Array } | null> {
  try {
    const res = await fetch('/cjc-header.jpg');
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    const dataUrl = `data:image/jpeg;base64,${btoa(binary)}`;
    return { dataUrl, bytes };
  } catch {
    return null;
  }
}

interface RenderedPieChart {
  dataUrl: string;
  bytes: Uint8Array;
  width: number;
  height: number;
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const base64 = dataUrl.split(',')[1] || '';
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

/**
 * Renders a high-DPI Pie Graph matching the Annual Reference Document format
 * (6 colored slices with crisp external labels & percentages + leader lines).
 */
function renderAnnualSectionPieChart(
  sectionShares: AnnualSectionShare[],
  totalUsers: number
): RenderedPieChart | null {
  if (typeof document === 'undefined') return null;

  const width = 920;
  const height = 430;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);

  const cx = width / 2;
  const cy = height / 2 + 4;
  const radius = 152;

  const nonZero = sectionShares.filter((s) => s.total > 0);

  if (totalUsers <= 0 || nonZero.length === 0) {
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = '#F5EBDD';
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#D6C3A9';
    ctx.stroke();

    ctx.fillStyle = '#6E665E';
    ctx.font = 'bold 18px system-ui, -apple-system, Segoe UI, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('No Recorded Student Data', cx, cy);
  } else {
    // Draw slices starting at 12 o'clock (-PI / 2)
    let startAngle = -Math.PI / 2;
    const labelPlacements: Array<{
      share: AnnualSectionShare;
      midAngle: number;
      edgeX: number;
      edgeY: number;
      elbowX: number;
      elbowY: number;
      isRight: boolean;
    }> = [];

    nonZero.forEach((sec) => {
      const frac = sec.total / totalUsers;
      const sweep = frac * Math.PI * 2;
      const endAngle = startAngle + sweep;

      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, radius, startAngle, endAngle);
      ctx.closePath();
      ctx.fillStyle = sec.color;
      ctx.fill();

      if (nonZero.length > 1) {
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = '#FFFFFF';
        ctx.stroke();
      }

      const midAngle = startAngle + sweep / 2;
      const cos = Math.cos(midAngle);
      const sin = Math.sin(midAngle);
      const edgeX = cx + radius * cos;
      const edgeY = cy + radius * sin;
      const elbowX = cx + (radius + 26) * cos;
      const elbowY = cy + (radius + 26) * sin;

      labelPlacements.push({
        share: sec,
        midAngle,
        edgeX,
        edgeY,
        elbowX,
        elbowY,
        isRight: cos >= 0,
      });

      startAngle = endAngle;
    });

    // Separate left and right side labels and prevent vertical overlap
    const adjustSide = (
      items: typeof labelPlacements,
      minGap: number
    ) => {
      items.sort((a, b) => a.elbowY - b.elbowY);
      for (let i = 1; i < items.length; i++) {
        if (items[i].elbowY - items[i - 1].elbowY < minGap) {
          items[i].elbowY = items[i - 1].elbowY + minGap;
        }
      }
      // Clamp within canvas bounds
      for (let i = items.length - 1; i >= 0; i--) {
        if (items[i].elbowY > height - 26) {
          items[i].elbowY = height - 26;
          if (i > 0 && items[i].elbowY - items[i - 1].elbowY < minGap) {
            items[i - 1].elbowY = items[i].elbowY - minGap;
          }
        }
      }
      items.forEach((item) => {
        if (item.elbowY < 26) item.elbowY = 26;
      });
    };

    const rightItems = labelPlacements.filter((p) => p.isRight);
    const leftItems = labelPlacements.filter((p) => !p.isRight);
    adjustSide(rightItems, 44);
    adjustSide(leftItems, 44);

    [...rightItems, ...leftItems].forEach((p) => {
      const endX = p.isRight ? Math.max(p.elbowX + 24, cx + radius + 54) : Math.min(p.elbowX - 24, cx - radius - 54);
      ctx.beginPath();
      ctx.moveTo(p.edgeX, p.edgeY);
      ctx.lineTo(p.elbowX, p.elbowY);
      ctx.lineTo(endX, p.elbowY);
      ctx.strokeStyle = '#6E665E';
      ctx.lineWidth = 1.6;
      ctx.stroke();

      const textX = p.isRight ? endX + 8 : endX - 8;
      ctx.textAlign = p.isRight ? 'left' : 'right';
      ctx.textBaseline = 'middle';

      ctx.fillStyle = '#1E1B18';
      ctx.font = 'bold 15px system-ui, -apple-system, Segoe UI, sans-serif';
      ctx.fillText(p.share.label, textX, p.elbowY - 9);

      ctx.fillStyle = p.share.color;
      ctx.font = 'bold 14px system-ui, -apple-system, Segoe UI, sans-serif';
      ctx.fillText(`${p.share.percentage.toFixed(2)}%`, textX, p.elbowY + 10);
    });
  }

  const dataUrl = canvas.toDataURL('image/png');
  return {
    dataUrl,
    bytes: dataUrlToBytes(dataUrl),
    width,
    height,
  };
}

function drawPdfHeader(
  doc: jsPDF,
  headerBanner: { dataUrl: string; bytes: Uint8Array } | null,
  departmentName: string,
  reportTitle: string,
  periodSubtitle: string,
  audienceLabel: string
): number {
  const pageWidth = doc.internal.pageSize.getWidth();
  let y = 0;

  if (headerBanner) {
    try {
      const headerH = Math.round(pageWidth * CJC_HEADER_ASPECT * 0.74);
      doc.addImage(headerBanner.dataUrl, 'JPEG', 0, 0, pageWidth, headerH);
      y = headerH + 14;
    } catch {
      y = 24;
    }
  } else {
    y = 24;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(30, 27, 24);
  doc.text(departmentName.toUpperCase(), pageWidth / 2, y, { align: 'center' });
  doc.text(reportTitle.toUpperCase(), pageWidth / 2, y + 15, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(92, 84, 78);
  doc.text(periodSubtitle, pageWidth / 2, y + 29, { align: 'center' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(168, 50, 50);
  doc.text(audienceLabel.toUpperCase(), pageWidth / 2, y + 43, { align: 'center' });

  return y + 52;
}

function drawPdfNarrativeBox(
  doc: jsPDF,
  startY: number,
  x: number,
  width: number,
  findingsText: string,
  recommendationText: string
): number {
  const pageHeight = doc.internal.pageSize.getHeight();
  const safeFindings = findingsText.trim();
  const safeRec = recommendationText.trim();

  const innerW = width - 20;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  const findingsLines: string[] = safeFindings
    ? doc.splitTextToSize(safeFindings, innerW)
    : ['(Not yet entered by librarian)'];
  const recLines: string[] = safeRec
    ? doc.splitTextToSize(safeRec, innerW)
    : ['(Not yet entered by librarian)'];

  const lineH = 11.5;
  const boxH =
    20 +
    findingsLines.length * lineH +
    14 +
    14 +
    recLines.length * lineH +
    12;

  let y = startY;
  if (y + boxH > pageHeight - 28) {
    doc.addPage();
    y = 32;
  }

  doc.setFillColor(250, 245, 238);
  doc.setDrawColor(214, 195, 169);
  doc.setLineWidth(0.8);
  doc.roundedRect(x, y, width, boxH, 4, 4, 'FD');

  let ty = y + 14;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(168, 50, 50);
  doc.text('Findings & Analysis:', x + 10, ty);
  ty += 12;

  doc.setFont('helvetica', safeFindings ? 'normal' : 'italic');
  doc.setFontSize(8.5);
  doc.setTextColor(safeFindings ? 30 : 130, safeFindings ? 27 : 122, safeFindings ? 24 : 114);
  doc.text(findingsLines, x + 10, ty);
  ty += findingsLines.length * lineH + 10;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(46, 90, 68);
  doc.text('Recommendation:', x + 10, ty);
  ty += 12;

  doc.setFont('helvetica', safeRec ? 'normal' : 'italic');
  doc.setFontSize(8.5);
  doc.setTextColor(safeRec ? 30 : 130, safeRec ? 27 : 122, safeRec ? 24 : 114);
  doc.text(recLines, x + 10, ty);

  return y + boxH + 10;
}

function drawPdfSignatories(doc: jsPDF, report: AnnualSeatingReportData, startY: number): void {
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 36;
  let y = startY;

  if (y + 68 > pageHeight - 20) {
    doc.addPage();
    y = 48;
  }

  const colW = (pageWidth - margin * 2 - 40) / 2;
  const leftX = margin;
  const rightX = margin + colW + 40;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(92, 84, 78);
  doc.text('Prepared by:', leftX, y);
  doc.text('Noted by:', rightX, y);

  const lineY = y + 34;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(30, 27, 24);
  doc.text(report.preparedByName.toUpperCase(), leftX, lineY - 4);
  doc.text(
    report.notedByName ? report.notedByName.toUpperCase() : '',
    rightX,
    lineY - 4
  );

  doc.setDrawColor(110, 102, 94);
  doc.setLineWidth(0.7);
  doc.line(leftX, lineY, leftX + 210, lineY);
  doc.line(rightX, lineY, rightX + 210, lineY);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(92, 84, 78);
  doc.text(report.preparedByPosition, leftX, lineY + 12);
  doc.text(report.notedByPosition, rightX, lineY + 12);
}

/**
 * 1. OFFICIAL PDF (.pdf) EXPORT — ANNUAL & SEMESTER SUMMARY (LANDSCAPE A4, NO FOOTER)
 */
export async function exportAnnualSeatingToPDF(
  report: AnnualSeatingReportData
): Promise<void> {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 28;
  const contentW = pageWidth - margin * 2;
  const headerBanner = await loadHeaderBannerAssets();

  const studentTables: AnnualStudentTableSummary[] = [
    report.studentsAnnual,
    report.studentsFirstSem,
    report.studentsSecondSem,
  ];

  const facultyTables: AnnualFacultyTableSummary[] = [
    report.facultyAnnual,
    report.facultyFirstSem,
    report.facultySecondSem,
  ];

  // Render the 3 College Students tables (Annual, 1st Sem, 2nd Sem)
  studentTables.forEach((tbl, index) => {
    if (index > 0) doc.addPage();

    const startY = drawPdfHeader(
      doc,
      headerBanner,
      report.departmentName,
      tbl.reportTitle,
      tbl.periodSubtitle,
      tbl.audienceLabel
    );

    const head = [
      [
        'MONTH',
        'Circulation\nSection',
        'Periodical\nSection',
        'Reference\nSection',
        'Filipiniana\nSection',
        'Learning\nCommons',
        'Discussion\nRooms',
        'Total\nUsers',
        'No. of\nSchool Days',
        'Total No. of\nStudents',
        'Ave. Daily\nUse',
        'No. of Library\nHour/day',
        'Ave. No. of\nUsers/Hour',
      ],
    ];

    const body = tbl.rows.map((r) => [
      r.monthLabel,
      r.circulation.toLocaleString(),
      r.periodical.toLocaleString(),
      r.reference.toLocaleString(),
      r.filipiniana.toLocaleString(),
      r.learning_commons.toLocaleString(),
      r.discussion_rooms.toLocaleString(),
      r.totalUsers.toLocaleString(),
      String(r.schoolDays),
      r.totalStudents.toLocaleString(),
      formatStatDecimal(r.aveDailyUse),
      formatLibraryHours(r.libraryHoursPerDay),
      formatStatDecimal(r.aveUsersPerHour),
    ]);

    body.push([
      'TOTAL',
      tbl.totals.circulation.toLocaleString(),
      tbl.totals.periodical.toLocaleString(),
      tbl.totals.reference.toLocaleString(),
      tbl.totals.filipiniana.toLocaleString(),
      tbl.totals.learning_commons.toLocaleString(),
      tbl.totals.discussion_rooms.toLocaleString(),
      tbl.totals.totalUsers.toLocaleString(),
      String(tbl.totals.schoolDays),
      tbl.totals.totalStudents.toLocaleString(),
      formatStatDecimal(tbl.totals.aveDailyUse),
      formatLibraryHours(tbl.totals.libraryHoursPerDay),
      formatStatDecimal(tbl.totals.aveUsersPerHour),
    ]);

    autoTable(doc, {
      startY,
      head,
      body,
      margin: { left: margin, right: margin },
      theme: 'grid',
      styles: {
        font: 'helvetica',
        fontSize: 7.5,
        cellPadding: 3.5,
        textColor: [30, 27, 24],
        lineColor: [214, 195, 169],
        lineWidth: 0.5,
        halign: 'right',
        valign: 'middle',
      },
      headStyles: {
        fillColor: [168, 50, 50],
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        fontSize: 7.2,
        halign: 'center',
      },
      columnStyles: {
        0: { halign: 'left', fontStyle: 'bold', cellWidth: 74 },
        7: { fontStyle: 'bold' },
      },
      didParseCell: (data) => {
        if (data.section === 'body' && data.row.index === body.length - 1) {
          data.cell.styles.fillColor = [245, 235, 221];
          data.cell.styles.fontStyle = 'bold';
          data.cell.styles.textColor = [168, 50, 50];
        }
      },
    });

    const afterTableY = ((doc as any).lastAutoTable?.finalY || startY + 180) + 10;
    const narrative = report.narratives[tbl.sectionId];
    const pieChart = renderAnnualSectionPieChart(tbl.sectionShares, tbl.totals.totalUsers);

    // Side-by-side Findings & Analysis + Pie Graph when vertical space fits cleanly
    if (pieChart) {
      const remainingH = pageHeight - afterTableY - 24;
      if (remainingH >= 155) {
        const leftW = contentW * 0.54;
        const rightW = contentW * 0.44;
        const chartH = Math.min(remainingH, rightW * (pieChart.height / pieChart.width));
        const chartW = chartH * (pieChart.width / pieChart.height);
        drawPdfNarrativeBox(
          doc,
          afterTableY,
          margin,
          leftW,
          narrative.findingsAnalysis,
          narrative.recommendation
        );
        doc.addImage(
          pieChart.dataUrl,
          'PNG',
          margin + leftW + (contentW - leftW - chartW) / 2 + 4,
          afterTableY,
          chartW,
          chartH
        );
      } else {
        const afterNarrY = drawPdfNarrativeBox(
          doc,
          afterTableY,
          margin,
          contentW,
          narrative.findingsAnalysis,
          narrative.recommendation
        );
        let chartY = afterNarrY;
        const chartW = 390;
        const chartH = chartW * (pieChart.height / pieChart.width);
        if (chartY + chartH > pageHeight - 24) {
          doc.addPage();
          chartY = 36;
        }
        doc.addImage(
          pieChart.dataUrl,
          'PNG',
          (pageWidth - chartW) / 2,
          chartY,
          chartW,
          chartH
        );
      }
    } else {
      drawPdfNarrativeBox(
        doc,
        afterTableY,
        margin,
        contentW,
        narrative.findingsAnalysis,
        narrative.recommendation
      );
    }
  });

  // Render the 3 Faculty tables (Annual, 1st Sem, 2nd Sem)
  facultyTables.forEach((tbl, index) => {
    doc.addPage();

    const startY = drawPdfHeader(
      doc,
      headerBanner,
      report.departmentName,
      tbl.reportTitle,
      tbl.periodSubtitle,
      tbl.audienceLabel
    );

    const head = [
      [
        'MONTH',
        'No. of School Days',
        'TOTAL USERS',
        'No. of Faculty (FTE)',
        'Average Daily Use',
        'No. of Library Hour/day',
        'Ave. No. of Users/Hour',
      ],
    ];

    const body = tbl.rows.map((r) => [
      r.monthLabel,
      String(r.schoolDays),
      r.totalUsers.toLocaleString(),
      r.facultyFTE.toLocaleString(),
      formatStatDecimal(r.aveDailyUse),
      formatLibraryHours(r.libraryHoursPerDay),
      formatStatDecimal(r.aveUsersPerHour),
    ]);

    body.push([
      'TOTAL',
      String(tbl.totals.schoolDays),
      tbl.totals.totalUsers.toLocaleString(),
      tbl.totals.facultyFTE.toLocaleString(),
      formatStatDecimal(tbl.totals.aveDailyUse),
      formatLibraryHours(tbl.totals.libraryHoursPerDay),
      formatStatDecimal(tbl.totals.aveUsersPerHour),
    ]);

    autoTable(doc, {
      startY,
      head,
      body,
      margin: { left: margin + 36, right: margin + 36 },
      theme: 'grid',
      styles: {
        font: 'helvetica',
        fontSize: 8.5,
        cellPadding: 4.5,
        textColor: [30, 27, 24],
        lineColor: [214, 195, 169],
        lineWidth: 0.5,
        halign: 'right',
        valign: 'middle',
      },
      headStyles: {
        fillColor: [46, 90, 68],
        textColor: [255, 255, 255],
        fontStyle: 'bold',
        fontSize: 8.2,
        halign: 'center',
      },
      columnStyles: {
        0: { halign: 'left', fontStyle: 'bold', cellWidth: 115 },
        2: { fontStyle: 'bold' },
      },
      didParseCell: (data) => {
        if (data.section === 'body' && data.row.index === body.length - 1) {
          data.cell.styles.fillColor = [245, 235, 221];
          data.cell.styles.fontStyle = 'bold';
          data.cell.styles.textColor = [46, 90, 68];
        }
      },
    });

    const afterTableY = ((doc as any).lastAutoTable?.finalY || startY + 180) + 14;
    const narrative = report.narratives[tbl.sectionId];
    const afterNarrY = drawPdfNarrativeBox(
      doc,
      afterTableY,
      margin + 36,
      contentW - 72,
      narrative.findingsAnalysis,
      narrative.recommendation
    );

    // Place signatories on the final page (2nd Sem Faculty) and on Annual Summary Faculty
    if (index === facultyTables.length - 1) {
      drawPdfSignatories(doc, report, afterNarrY + 10);
    }
  });

  const fileSlug = sanitizeFileSlug(`SY_${report.schoolYear}`);
  doc.save(`LIRC_Annual_Seating_Statistics_${fileSlug}.pdf`);
}

/**
 * 2. OFFICIAL WORD (.docx) EXPORT — ANNUAL & SEMESTER SUMMARY (LANDSCAPE)
 */
export async function exportAnnualSeatingToWord(
  report: AnnualSeatingReportData
): Promise<void> {
  const headerBanner = await loadHeaderBannerAssets();

  const tableBorder = {
    style: BorderStyle.SINGLE,
    size: 4,
    color: 'D6C3A9',
  };
  const cellBorders = {
    top: tableBorder,
    bottom: tableBorder,
    left: tableBorder,
    right: tableBorder,
  };

  const makeHeaderSection = (
    reportTitle: string,
    periodSubtitle: string,
    audienceLabel: string,
    addPageBreakBefore: boolean
  ): Paragraph[] => {
    const out: Paragraph[] = [];
    if (addPageBreakBefore) {
      out.push(new Paragraph({ children: [new PageBreak()] }));
    }
    if (headerBanner) {
      out.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          indent: { left: -600, right: -600 },
          spacing: { before: 0, after: 140 },
          children: [
            new ImageRun({
              type: 'jpg',
              data: headerBanner.bytes,
              transformation: {
                width: 1122,
                height: Math.round(1122 * CJC_HEADER_ASPECT * 0.74),
              },
            }),
          ],
        })
      );
    }
    out.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 30 },
        children: [
          new TextRun({
            text: report.departmentName.toUpperCase(),
            bold: true,
            size: 23,
            color: '1E1B18',
            font: 'Calibri',
          }),
        ],
      }),
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 30 },
        children: [
          new TextRun({
            text: reportTitle.toUpperCase(),
            bold: true,
            size: 23,
            color: '1E1B18',
            font: 'Calibri',
          }),
        ],
      }),
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 30 },
        children: [
          new TextRun({
            text: periodSubtitle,
            size: 19,
            color: '5C544E',
            font: 'Calibri',
          }),
        ],
      }),
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 140 },
        children: [
          new TextRun({
            text: audienceLabel.toUpperCase(),
            bold: true,
            size: 21,
            color: audienceLabel === 'FACULTY' ? '2E5A44' : 'A83232',
            font: 'Calibri',
          }),
        ],
      })
    );
    return out;
  };

  const makeNarrativeBlock = (findingsText: string, recommendationText: string): Table => {
    const safeFindings = findingsText.trim();
    const safeRec = recommendationText.trim();

    return new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: [
        new TableRow({
          children: [
            new TableCell({
              borders: cellBorders,
              shading: { type: ShadingType.CLEAR, color: 'auto', fill: 'FAF5EE' },
              margins: { top: 120, bottom: 120, left: 160, right: 160 },
              children: [
                new Paragraph({
                  spacing: { after: 60 },
                  children: [
                    new TextRun({
                      text: 'Findings & Analysis: ',
                      bold: true,
                      size: 19,
                      color: 'A83232',
                      font: 'Calibri',
                    }),
                    new TextRun({
                      text: safeFindings || '(Not yet entered by librarian)',
                      italics: !safeFindings,
                      size: 18,
                      color: safeFindings ? '1E1B18' : '8C827A',
                      font: 'Calibri',
                    }),
                  ],
                }),
                new Paragraph({
                  spacing: { before: 80, after: 0 },
                  children: [
                    new TextRun({
                      text: 'Recommendation: ',
                      bold: true,
                      size: 19,
                      color: '2E5A44',
                      font: 'Calibri',
                    }),
                    new TextRun({
                      text: safeRec || '(Not yet entered by librarian)',
                      italics: !safeRec,
                      size: 18,
                      color: safeRec ? '1E1B18' : '8C827A',
                      font: 'Calibri',
                    }),
                  ],
                }),
              ],
            }),
          ],
        }),
      ],
    });
  };

  const buildCell = (
    text: string,
    opts?: {
      bold?: boolean;
      align?: (typeof AlignmentType)[keyof typeof AlignmentType];
      fill?: string;
      color?: string;
      size?: number;
    }
  ): TableCell =>
    new TableCell({
      borders: cellBorders,
      shading: opts?.fill
        ? { type: ShadingType.CLEAR, color: 'auto', fill: opts.fill }
        : undefined,
      margins: { top: 60, bottom: 60, left: 70, right: 70 },
      children: [
        new Paragraph({
          alignment: opts?.align ?? AlignmentType.RIGHT,
          children: [
            new TextRun({
              text,
              bold: opts?.bold ?? false,
              size: opts?.size ?? 16,
              color: opts?.color ?? '1E1B18',
              font: 'Calibri',
            }),
          ],
        }),
      ],
    });

  const children: Array<Paragraph | Table> = [];

  const studentTables: AnnualStudentTableSummary[] = [
    report.studentsAnnual,
    report.studentsFirstSem,
    report.studentsSecondSem,
  ];

  studentTables.forEach((tbl, idx) => {
    children.push(
      ...makeHeaderSection(tbl.reportTitle, tbl.periodSubtitle, tbl.audienceLabel, idx > 0)
    );

    const headers = [
      'MONTH',
      'Circulation Section',
      'Periodical Section',
      'Reference Section',
      'Filipiniana Section',
      'Learning Commons',
      'Discussion Rooms',
      'Total Users',
      'No. of School Days',
      'Total No. of Students',
      'Ave. Daily Use',
      'No. of Library Hour/day',
      'Ave. No. of Users/Hour',
    ];

    const rows: TableRow[] = [
      new TableRow({
        tableHeader: true,
        children: headers.map((h) =>
          buildCell(h, {
            bold: true,
            align: AlignmentType.CENTER,
            fill: 'A83232',
            color: 'FFFFFF',
            size: 15,
          })
        ),
      }),
      ...tbl.rows.map(
        (r) =>
          new TableRow({
            children: [
              buildCell(r.monthLabel, { bold: true, align: AlignmentType.LEFT }),
              buildCell(r.circulation.toLocaleString()),
              buildCell(r.periodical.toLocaleString()),
              buildCell(r.reference.toLocaleString()),
              buildCell(r.filipiniana.toLocaleString()),
              buildCell(r.learning_commons.toLocaleString()),
              buildCell(r.discussion_rooms.toLocaleString()),
              buildCell(r.totalUsers.toLocaleString(), { bold: true }),
              buildCell(String(r.schoolDays)),
              buildCell(r.totalStudents.toLocaleString()),
              buildCell(formatStatDecimal(r.aveDailyUse)),
              buildCell(formatLibraryHours(r.libraryHoursPerDay)),
              buildCell(formatStatDecimal(r.aveUsersPerHour)),
            ],
          })
      ),
      new TableRow({
        children: [
          buildCell('TOTAL', {
            bold: true,
            align: AlignmentType.LEFT,
            fill: 'F5EBDD',
            color: 'A83232',
          }),
          buildCell(tbl.totals.circulation.toLocaleString(), { bold: true, fill: 'F5EBDD', color: 'A83232' }),
          buildCell(tbl.totals.periodical.toLocaleString(), { bold: true, fill: 'F5EBDD', color: 'A83232' }),
          buildCell(tbl.totals.reference.toLocaleString(), { bold: true, fill: 'F5EBDD', color: 'A83232' }),
          buildCell(tbl.totals.filipiniana.toLocaleString(), { bold: true, fill: 'F5EBDD', color: 'A83232' }),
          buildCell(tbl.totals.learning_commons.toLocaleString(), { bold: true, fill: 'F5EBDD', color: 'A83232' }),
          buildCell(tbl.totals.discussion_rooms.toLocaleString(), { bold: true, fill: 'F5EBDD', color: 'A83232' }),
          buildCell(tbl.totals.totalUsers.toLocaleString(), { bold: true, fill: 'F5EBDD', color: 'A83232' }),
          buildCell(String(tbl.totals.schoolDays), { bold: true, fill: 'F5EBDD', color: 'A83232' }),
          buildCell(tbl.totals.totalStudents.toLocaleString(), { bold: true, fill: 'F5EBDD', color: 'A83232' }),
          buildCell(formatStatDecimal(tbl.totals.aveDailyUse), { bold: true, fill: 'F5EBDD', color: 'A83232' }),
          buildCell(formatLibraryHours(tbl.totals.libraryHoursPerDay), { bold: true, fill: 'F5EBDD', color: 'A83232' }),
          buildCell(formatStatDecimal(tbl.totals.aveUsersPerHour), { bold: true, fill: 'F5EBDD', color: 'A83232' }),
        ],
      }),
    ];

    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows,
      })
    );

    children.push(new Paragraph({ spacing: { after: 120 }, children: [] }));

    const narrative = report.narratives[tbl.sectionId];
    children.push(makeNarrativeBlock(narrative.findingsAnalysis, narrative.recommendation));

    const pie = renderAnnualSectionPieChart(tbl.sectionShares, tbl.totals.totalUsers);
    if (pie) {
      children.push(
        new Paragraph({
          alignment: AlignmentType.CENTER,
          spacing: { before: 140, after: 80 },
          children: [
            new ImageRun({
              type: 'png',
              data: pie.bytes,
              transformation: {
                width: 560,
                height: Math.round(560 * (pie.height / pie.width)),
              },
            }),
          ],
        })
      );
    }
  });

  const facultyTables: AnnualFacultyTableSummary[] = [
    report.facultyAnnual,
    report.facultyFirstSem,
    report.facultySecondSem,
  ];

  facultyTables.forEach((tbl) => {
    children.push(
      ...makeHeaderSection(tbl.reportTitle, tbl.periodSubtitle, tbl.audienceLabel, true)
    );

    const headers = [
      'MONTH',
      'No. of School Days',
      'TOTAL USERS',
      'No. of Faculty (FTE)',
      'Average Daily Use',
      'No. of Library Hour/day',
      'Ave. No. of Users/Hour',
    ];

    const rows: TableRow[] = [
      new TableRow({
        tableHeader: true,
        children: headers.map((h) =>
          buildCell(h, {
            bold: true,
            align: AlignmentType.CENTER,
            fill: '2E5A44',
            color: 'FFFFFF',
            size: 16,
          })
        ),
      }),
      ...tbl.rows.map(
        (r) =>
          new TableRow({
            children: [
              buildCell(r.monthLabel, { bold: true, align: AlignmentType.LEFT }),
              buildCell(String(r.schoolDays)),
              buildCell(r.totalUsers.toLocaleString(), { bold: true }),
              buildCell(r.facultyFTE.toLocaleString()),
              buildCell(formatStatDecimal(r.aveDailyUse)),
              buildCell(formatLibraryHours(r.libraryHoursPerDay)),
              buildCell(formatStatDecimal(r.aveUsersPerHour)),
            ],
          })
      ),
      new TableRow({
        children: [
          buildCell('TOTAL', {
            bold: true,
            align: AlignmentType.LEFT,
            fill: 'F5EBDD',
            color: '2E5A44',
          }),
          buildCell(String(tbl.totals.schoolDays), { bold: true, fill: 'F5EBDD', color: '2E5A44' }),
          buildCell(tbl.totals.totalUsers.toLocaleString(), { bold: true, fill: 'F5EBDD', color: '2E5A44' }),
          buildCell(tbl.totals.facultyFTE.toLocaleString(), { bold: true, fill: 'F5EBDD', color: '2E5A44' }),
          buildCell(formatStatDecimal(tbl.totals.aveDailyUse), { bold: true, fill: 'F5EBDD', color: '2E5A44' }),
          buildCell(formatLibraryHours(tbl.totals.libraryHoursPerDay), { bold: true, fill: 'F5EBDD', color: '2E5A44' }),
          buildCell(formatStatDecimal(tbl.totals.aveUsersPerHour), { bold: true, fill: 'F5EBDD', color: '2E5A44' }),
        ],
      }),
    ];

    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows,
      })
    );

    children.push(new Paragraph({ spacing: { after: 120 }, children: [] }));
    const narrative = report.narratives[tbl.sectionId];
    children.push(makeNarrativeBlock(narrative.findingsAnalysis, narrative.recommendation));
  });

  // Signatories at end of document
  const noBorder = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
  children.push(
    new Paragraph({ spacing: { before: 260 }, children: [] }),
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: [
        new TableRow({
          children: [
            new TableCell({
              borders: { top: noBorder, bottom: noBorder, left: noBorder, right: noBorder },
              children: [
                new Paragraph({
                  spacing: { after: 260 },
                  children: [
                    new TextRun({ text: 'Prepared by:', size: 18, color: '5C544E', font: 'Calibri' }),
                  ],
                }),
                new Paragraph({
                  children: [
                    new TextRun({
                      text: report.preparedByName.toUpperCase(),
                      bold: true,
                      underline: {},
                      size: 20,
                      color: '1E1B18',
                      font: 'Calibri',
                    }),
                  ],
                }),
                new Paragraph({
                  children: [
                    new TextRun({
                      text: report.preparedByPosition,
                      size: 18,
                      color: '5C544E',
                      font: 'Calibri',
                    }),
                  ],
                }),
              ],
            }),
            new TableCell({
              borders: { top: noBorder, bottom: noBorder, left: noBorder, right: noBorder },
              children: [
                new Paragraph({
                  spacing: { after: 260 },
                  children: [
                    new TextRun({ text: 'Noted by:', size: 18, color: '5C544E', font: 'Calibri' }),
                  ],
                }),
                new Paragraph({
                  children: [
                    new TextRun({
                      text: report.notedByName
                        ? report.notedByName.toUpperCase()
                        : '____________________________',
                      bold: true,
                      underline: {},
                      size: 20,
                      color: '1E1B18',
                      font: 'Calibri',
                    }),
                  ],
                }),
                new Paragraph({
                  children: [
                    new TextRun({
                      text: report.notedByPosition,
                      size: 18,
                      color: '5C544E',
                      font: 'Calibri',
                    }),
                  ],
                }),
              ],
            }),
          ],
        }),
      ],
    })
  );

  const wordDoc = new Document({
    sections: [
      {
        properties: {
          page: {
            size: {
              orientation: PageOrientation.LANDSCAPE,
            },
            margin: {
              top: 0,
              bottom: 600,
              left: 600,
              right: 600,
            },
          },
        },
        children,
      },
    ],
  });

  const blob = await Packer.toBlob(wordDoc);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const fileSlug = sanitizeFileSlug(`SY_${report.schoolYear}`);
  a.href = url;
  a.download = `LIRC_Annual_Seating_Statistics_${fileSlug}.docx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * 3. OFFICIAL EXCEL (.xlsx) EXPORT — 6-SHEET WORKBOOK WITH LIVE FORMULAS
 */
export function exportAnnualSeatingToExcel(report: AnnualSeatingReportData): void {
  const wb = XLSX.utils.book_new();

  const buildStudentSheet = (tbl: AnnualStudentTableSummary, sheetName: string) => {
    const aoa: Array<Array<string | number | { f: string }>> = [
      [report.institutionName.toUpperCase()],
      [report.departmentName.toUpperCase()],
      [tbl.reportTitle.toUpperCase()],
      [tbl.periodSubtitle],
      [tbl.audienceLabel],
      [],
      [
        'MONTH',
        'Circulation Section',
        'Periodical Section',
        'Reference Section',
        'Filipiniana Section',
        'Learning Commons',
        'Discussion Rooms',
        'Total Users',
        'No. of School Days',
        'Total No. of Students',
        'Ave. Daily Use',
        'No. of Library Hour/day',
        'Ave. No. of Users/Hour',
      ],
    ];

    const firstDataRow = 8; // 1-indexed Excel row
    tbl.rows.forEach((r, idx) => {
      const rowNum = firstDataRow + idx;
      aoa.push([
        r.monthLabel,
        r.circulation,
        r.periodical,
        r.reference,
        r.filipiniana,
        r.learning_commons,
        r.discussion_rooms,
        { f: `SUM(B${rowNum}:G${rowNum})` },
        r.schoolDays,
        r.totalStudents,
        { f: `IF(I${rowNum}>0,ROUND(H${rowNum}/I${rowNum},2),0)` },
        Number(r.libraryHoursPerDay.toFixed(2)),
        { f: `IF(L${rowNum}>0,ROUND(K${rowNum}/L${rowNum},2),0)` },
      ]);
    });

    const lastDataRow = firstDataRow + tbl.rows.length - 1;
    const totalRow = lastDataRow + 1;
    aoa.push([
      'TOTAL',
      { f: `SUM(B${firstDataRow}:B${lastDataRow})` },
      { f: `SUM(C${firstDataRow}:C${lastDataRow})` },
      { f: `SUM(D${firstDataRow}:D${lastDataRow})` },
      { f: `SUM(E${firstDataRow}:E${lastDataRow})` },
      { f: `SUM(F${firstDataRow}:F${lastDataRow})` },
      { f: `SUM(G${firstDataRow}:G${lastDataRow})` },
      { f: `SUM(H${firstDataRow}:H${lastDataRow})` },
      { f: `SUM(I${firstDataRow}:I${lastDataRow})` },
      tbl.totals.totalStudents,
      { f: `IF(I${totalRow}>0,ROUND(H${totalRow}/I${totalRow},2),0)` },
      Number(tbl.totals.libraryHoursPerDay.toFixed(2)),
      { f: `IF(L${totalRow}>0,ROUND(K${totalRow}/L${totalRow},2),0)` },
    ]);

    const narrative = report.narratives[tbl.sectionId];
    aoa.push([]);
    aoa.push(['SECTION PERCENTAGE DISTRIBUTION']);
    aoa.push(['Section', 'Total Users', 'Share (%)']);
    tbl.sectionShares.forEach((s) => {
      aoa.push([s.label, s.total, `${s.percentage.toFixed(2)}%`]);
    });
    aoa.push([]);
    aoa.push(['Findings & Analysis:', narrative.findingsAnalysis.trim() || '']);
    aoa.push(['Recommendation:', narrative.recommendation.trim() || '']);
    aoa.push([]);
    aoa.push(['Prepared by:', report.preparedByName, report.preparedByPosition]);
    aoa.push(['Noted by:', report.notedByName || '', report.notedByPosition]);

    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [
      { wch: 18 },
      { wch: 16 },
      { wch: 15 },
      { wch: 15 },
      { wch: 16 },
      { wch: 16 },
      { wch: 15 },
      { wch: 13 },
      { wch: 15 },
      { wch: 16 },
      { wch: 14 },
      { wch: 18 },
      { wch: 18 },
    ];
    XLSX.utils.book_append_sheet(wb, ws, sheetName);
  };

  const buildFacultySheet = (tbl: AnnualFacultyTableSummary, sheetName: string) => {
    const aoa: Array<Array<string | number | { f: string }>> = [
      [report.institutionName.toUpperCase()],
      [report.departmentName.toUpperCase()],
      [tbl.reportTitle.toUpperCase()],
      [tbl.periodSubtitle],
      [tbl.audienceLabel],
      [],
      [
        'MONTH',
        'No. of School Days',
        'TOTAL USERS',
        'No. of Faculty (FTE)',
        'Average Daily Use',
        'No. of Library Hour/day',
        'Ave. No. of Users/Hour',
      ],
    ];

    const firstDataRow = 8;
    tbl.rows.forEach((r, idx) => {
      const rowNum = firstDataRow + idx;
      aoa.push([
        r.monthLabel,
        r.schoolDays,
        r.totalUsers,
        r.facultyFTE,
        { f: `IF(B${rowNum}>0,ROUND(C${rowNum}/B${rowNum},2),0)` },
        Number(r.libraryHoursPerDay.toFixed(2)),
        { f: `IF(F${rowNum}>0,ROUND(E${rowNum}/F${rowNum},2),0)` },
      ]);
    });

    const lastDataRow = firstDataRow + tbl.rows.length - 1;
    const totalRow = lastDataRow + 1;
    aoa.push([
      'TOTAL',
      { f: `SUM(B${firstDataRow}:B${lastDataRow})` },
      { f: `SUM(C${firstDataRow}:C${lastDataRow})` },
      tbl.totals.facultyFTE,
      { f: `IF(B${totalRow}>0,ROUND(C${totalRow}/B${totalRow},2),0)` },
      Number(tbl.totals.libraryHoursPerDay.toFixed(2)),
      { f: `IF(F${totalRow}>0,ROUND(E${totalRow}/F${totalRow},2),0)` },
    ]);

    const narrative = report.narratives[tbl.sectionId];
    aoa.push([]);
    aoa.push(['Findings & Analysis:', narrative.findingsAnalysis.trim() || '']);
    aoa.push(['Recommendation:', narrative.recommendation.trim() || '']);
    aoa.push([]);
    aoa.push(['Prepared by:', report.preparedByName, report.preparedByPosition]);
    aoa.push(['Noted by:', report.notedByName || '', report.notedByPosition]);

    const ws = XLSX.utils.aoa_to_sheet(aoa);
    ws['!cols'] = [
      { wch: 18 },
      { wch: 18 },
      { wch: 15 },
      { wch: 18 },
      { wch: 18 },
      { wch: 20 },
      { wch: 20 },
    ];
    XLSX.utils.book_append_sheet(wb, ws, sheetName);
  };

  buildStudentSheet(report.studentsAnnual, 'Annual - Students');
  buildStudentSheet(report.studentsFirstSem, '1st Sem - Students');
  buildStudentSheet(report.studentsSecondSem, '2nd Sem - Students');
  buildFacultySheet(report.facultyAnnual, 'Annual - Faculty');
  buildFacultySheet(report.facultyFirstSem, '1st Sem - Faculty');
  buildFacultySheet(report.facultySecondSem, '2nd Sem - Faculty');

  const fileSlug = sanitizeFileSlug(`SY_${report.schoolYear}`);
  XLSX.writeFile(wb, `LIRC_Annual_Seating_Statistics_${fileSlug}.xlsx`);
}
