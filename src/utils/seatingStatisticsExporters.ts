import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import {
  AlignmentType,
  BorderStyle,
  Document,
  ImageRun,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import {
  formatLibraryHours,
  formatStatDecimal,
  OFFICIAL_SECTION_COLORS,
  OFFICIAL_USER_GROUP_COLORS,
  SeatingStatisticsByUserReportData,
  SeatingStatisticsReportData,
} from './seatingStatisticsReport';

function sanitizeFileSlug(label: string): string {
  return label
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

function getReportFileSuffix(report: SeatingStatisticsReportData): string {
  if (!report.isAreaFiltered) return '';
  if (report.sections.length === 1) {
    return `_${sanitizeFileSlug(report.sections[0].proseName)}`;
  }
  if (report.sections.length === 2) {
    return `_${sanitizeFileSlug(report.sections.map((s) => s.proseName).join('_'))}`;
  }
  return `_${report.sections.length}_Areas`;
}

const CJC_HEADER_ASPECT = 98 / 1024;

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
 * Renders the Consolidated Section Summary as a crisp high-DPI Pie Graph + Legend
 * for embedding in PDF and Word exports.
 */
function renderSeatingSummaryPieChart(report: SeatingStatisticsReportData): RenderedPieChart | null {
  if (typeof document === 'undefined') return null;

  const width = 1060;
  const height = 470;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Card background & border
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = '#D6C3A9';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, width - 2, height - 2);

  // Subtle parchment header strip inside chart card
  ctx.fillStyle = '#FAF5EE';
  ctx.fillRect(2, 2, width - 4, 48);
  ctx.strokeStyle = '#E6D7C3';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(2, 50);
  ctx.lineTo(width - 2, 50);
  ctx.stroke();

  ctx.fillStyle = '#A83232';
  ctx.font = 'bold 18px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('CONSOLIDATED SECTION SUMMARY — DISTRIBUTION BY LIBRARY SECTION', 24, 33);

  ctx.fillStyle = '#5C544E';
  ctx.font = '600 15px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(`Total Users: ${report.grandTotalUsers.toLocaleString()}`, width - 24, 32);

  // Pie chart geometry (left panel)
  const cx = 228;
  const cy = 262;
  const radius = 178;
  const total = report.grandTotalUsers;

  if (total <= 0) {
    // Empty pie state
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = '#F5EBDD';
    ctx.fill();
    ctx.strokeStyle = '#D6C3A9';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = '#6E665E';
    ctx.font = 'bold 17px system-ui, -apple-system, Segoe UI, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('No Recorded Data', cx, cy + 6);
  } else {
    const nonZero = report.sections.filter((s) => s.totalUsers > 0);
    let startAngle = -Math.PI / 2;

    nonZero.forEach((sec) => {
      const share = sec.totalUsers / total;
      const sweep = share * Math.PI * 2;
      const color = OFFICIAL_SECTION_COLORS[sec.key] || '#A83232';

      ctx.beginPath();
      if (nonZero.length === 1) {
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      } else {
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, radius, startAngle, startAngle + sweep);
        ctx.closePath();
      }
      ctx.fillStyle = color;
      ctx.fill();

      if (nonZero.length > 1) {
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 3;
        ctx.stroke();
      }

      // Draw percentage label on slice if >= 6%
      if (share >= 0.06) {
        const midAngle = nonZero.length === 1 ? -Math.PI / 2 : startAngle + sweep / 2;
        const labelRadius = nonZero.length === 1 ? 0 : radius * 0.62;
        const lx = cx + Math.cos(midAngle) * labelRadius;
        const ly = cy + Math.sin(midAngle) * labelRadius;
        const pctText = `${(share * 100).toFixed(1)}%`;

        ctx.fillStyle = sec.key === 'reference' ? '#1E1B18' : '#FFFFFF';
        ctx.font = 'bold 20px system-ui, -apple-system, Segoe UI, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(pctText, lx, ly);
      }

      startAngle += sweep;
    });
  }

  // Right-side detailed color-coded legend
  const legendX = 438;
  const legendW = width - legendX - 24;
  let ly = 80;
  const rowH = 60;
  ctx.textBaseline = 'alphabetic';

  report.sections.forEach((sec) => {
    const color = OFFICIAL_SECTION_COLORS[sec.key] || '#A83232';
    const sharePct = total > 0 ? (sec.totalUsers / total) * 100 : 0;
    const label = sec.subtitle ? `${sec.proseName} (Circulation & Periodicals)` : sec.proseName;

    // Row divider
    ctx.fillStyle = '#FAF5EE';
    ctx.fillRect(legendX, ly, legendW, rowH - 8);
    ctx.strokeStyle = '#E6D7C3';
    ctx.lineWidth = 1;
    ctx.strokeRect(legendX, ly, legendW, rowH - 8);

    // Color swatch
    ctx.fillStyle = color;
    ctx.fillRect(legendX + 12, ly + 12, 16, 24);

    // Section title
    ctx.fillStyle = '#1E1B18';
    ctx.font = 'bold 15px system-ui, -apple-system, Segoe UI, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(label, legendX + 38, ly + 21);

    // Secondary metrics line
    ctx.fillStyle = '#5C544E';
    ctx.font = 'normal 13px system-ui, -apple-system, Segoe UI, sans-serif';
    ctx.fillText(
      `Avg/Day: ${formatStatDecimal(sec.averageUsersPerDay)}   •   Avg/Hour: ${formatStatDecimal(
        sec.averageUsersPerHour
      )}   •   ${formatStatDecimal(sec.studentUsagePercentage)}% of students/day`,
      legendX + 38,
      ly + 40
    );

    // Right-aligned user count & pie share %
    ctx.fillStyle = '#A83232';
    ctx.font = 'bold 16px system-ui, -apple-system, Segoe UI, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(
      `${sec.totalUsers.toLocaleString()} (${sharePct.toFixed(1)}%)`,
      legendX + legendW - 14,
      ly + 23
    );

    ly += rowH;
  });

  // Overall Total footer bar under legend
  const footerY = ly + 4;
  ctx.fillStyle = '#F5EBDD';
  ctx.fillRect(legendX, footerY, legendW, 44);
  ctx.strokeStyle = '#D6C3A9';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(legendX, footerY, legendW, 44);

  const totalBarLabel = report.isAreaFiltered
    ? `SELECTED ${report.sections.length === 1 ? 'SECTION' : `SECTIONS (${report.sections.length})`} TOTAL`
    : 'OVERALL TOTAL (ALL 5 SECTIONS)';

  ctx.fillStyle = '#1E1B18';
  ctx.font = 'bold 14.5px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(totalBarLabel, legendX + 14, footerY + 27);

  ctx.fillStyle = '#A83232';
  ctx.font = 'bold 15px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(
    `${report.grandTotalUsers.toLocaleString()} users  •  ${formatStatDecimal(
      report.grandAverageUsersPerDay
    )}/day  •  ${formatStatDecimal(report.grandAverageUsersPerHour)}/hr`,
    legendX + legendW - 14,
    footerY + 27
  );

  const dataUrl = canvas.toDataURL('image/png');
  return {
    dataUrl,
    bytes: dataUrlToBytes(dataUrl),
    width,
    height,
  };
}

/**
 * 1. OFFICIAL PDF (.pdf) EXPORT
 * Formal, print-ready institutional LIRC Seating Statistics by Section report.
 */
export async function exportSeatingStatisticsToPDF(
  report: SeatingStatisticsReportData
): Promise<void> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 40;
  const contentWidth = pageWidth - margin * 2;
  const headerBanner = await loadHeaderBannerAssets();

  // Official Institutional Header Banner — full-bleed across the upper edges
  let y = 0;
  if (headerBanner) {
    try {
      const headerH = pageWidth * CJC_HEADER_ASPECT;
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
  doc.text(report.departmentName.toUpperCase(), pageWidth / 2, y + 6, { align: 'center' });
  doc.text(report.reportTitle, pageWidth / 2, y + 22, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(92, 84, 78);
  doc.text(
    `${report.semester}, SY: ${report.schoolYear}   |   Reporting Period: ${report.monthLabel}`,
    pageWidth / 2,
    y + 36,
    { align: 'center' }
  );

  if (report.isAreaFiltered) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(168, 50, 50);
    doc.text(`Areas Included: ${report.areaFilterLabel}`, pageWidth / 2, y + 48, {
      align: 'center',
      maxWidth: contentWidth,
    });
    y += 58;
  } else {
    y += 46;
  }
  doc.setDrawColor(214, 195, 169);
  doc.setLineWidth(1);
  doc.line(margin, y, pageWidth - margin, y);
  y += 12;

  // General Population & Operating Schedule Box
  doc.setFillColor(250, 245, 238); // Warm Parchment #FAF5EE
  doc.setDrawColor(230, 215, 195);
  doc.roundedRect(margin, y, contentWidth, 64, 5, 5, 'FD');

  const colLeftX = margin + 14;
  const colRightX = margin + contentWidth / 2 + 12;
  const valLeftX = margin + contentWidth / 2 - 14;
  const valRightX = pageWidth - margin - 14;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(168, 50, 50);
  doc.text('GENERAL POPULATION & SCHEDULE INFORMATION', colLeftX, y + 15);

  doc.setFontSize(9);
  doc.setTextColor(51, 47, 43);
  doc.setFont('helvetica', 'normal');
  doc.text('Total Student Population:', colLeftX, y + 34);
  doc.setFont('helvetica', 'bold');
  doc.text(report.totalStudentPopulation.toLocaleString(), valLeftX, y + 34, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.text('Total Faculty Population:', colLeftX, y + 50);
  doc.setFont('helvetica', 'bold');
  doc.text(report.totalFacultyPopulation.toLocaleString(), valLeftX, y + 50, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.text('Total No. of School Days:', colRightX, y + 34);
  doc.setFont('helvetica', 'bold');
  doc.text(String(report.totalSchoolDays), valRightX, y + 34, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.text('Library Hours per Day:', colRightX, y + 50);
  doc.setFont('helvetica', 'bold');
  doc.text(formatLibraryHours(report.averageLibraryHoursPerDay), valRightX, y + 50, {
    align: 'right',
  });

  y += 78;

  // Section-by-Section Statistical Breakdown Cards (2-column formal layout matching reference formulas)
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(51, 47, 43);
  doc.text('STATISTICAL COMPUTATIONS PER LIBRARY SECTION', margin, y);
  y += 10;

  const hoursLabel = formatLibraryHours(report.averageLibraryHoursPerDay);
  const gap = 12;
  const cardW = (contentWidth - gap) / 2;
  const cardH = 104;

  report.sections.forEach((sec, idx) => {
    const col = idx % 2;
    const isFullWidthLast = idx === report.sections.length - 1 && report.sections.length % 2 === 1;
    const drawW = isFullWidthLast ? contentWidth : cardW;
    const cardX = margin + (isFullWidthLast ? 0 : col * (cardW + gap));

    if (col === 0 && idx > 0) {
      y += cardH + 10;
    }

    if (y + cardH > pageHeight - 120) {
      doc.addPage();
      y = 40;
    }

    // Card frame
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(214, 195, 169);
    doc.setLineWidth(0.75);
    doc.roundedRect(cardX, y, drawW, cardH, 5, 5, 'FD');

    // Card header bar
    doc.setFillColor(245, 235, 221);
    doc.roundedRect(cardX, y, drawW, 24, 5, 5, 'F');
    doc.rect(cardX, y + 14, drawW, 10, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.8);
    doc.setTextColor(168, 50, 50);
    doc.text(sec.title, cardX + 10, y + 13);

    if (sec.subtitle) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(92, 84, 78);
      doc.text(sec.subtitle, cardX + 10, y + 21);
    }

    // Total Users pill on header right
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(51, 47, 43);
    doc.text(`Total Users: ${sec.totalUsers.toLocaleString()}`, cardX + drawW - 10, y + 15, {
      align: 'right',
    });

    // Formula rows inside card
    const row1Y = y + 40;
    const row2Y = y + 64;
    const row3Y = y + 88;
    const fracX = cardX + 10;
    const fracW = 54;
    const eqX = fracX + fracW + 8;

    const drawFormulaRow = (
      rowY: number,
      num: string,
      den: string,
      resultVal: string,
      desc: string
    ) => {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.6);
      doc.setTextColor(51, 47, 43);
      doc.text(num, fracX + fracW / 2, rowY - 3, { align: 'center' });
      doc.setDrawColor(110, 102, 94);
      doc.setLineWidth(0.6);
      doc.line(fracX + 4, rowY, fracX + fracW - 4, rowY);
      doc.setFont('helvetica', 'normal');
      doc.text(den, fracX + fracW / 2, rowY + 8, { align: 'center' });

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(168, 50, 50);
      doc.text(`= ${resultVal}`, eqX, rowY + 2);

      const resWidth = doc.getTextWidth(`= ${resultVal} `);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.6);
      doc.setTextColor(71, 64, 58);
      doc.text(desc, eqX + resWidth + 2, rowY + 2);
    };

    const avgDayStr = formatStatDecimal(sec.averageUsersPerDay);
    const avgHourStr = formatStatDecimal(sec.averageUsersPerHour);
    const pctStr = `${formatStatDecimal(sec.studentUsagePercentage)}%`;

    drawFormulaRow(
      row1Y,
      sec.totalUsers.toLocaleString(),
      String(report.totalSchoolDays),
      avgDayStr,
      'avg. users / day'
    );
    drawFormulaRow(
      row2Y,
      avgDayStr,
      hoursLabel,
      avgHourStr,
      'avg. users / hour'
    );
    drawFormulaRow(
      row3Y,
      avgDayStr,
      report.totalStudentPopulation.toLocaleString(),
      pctStr,
      'of students / day'
    );
  });

  y += cardH + 16;

  // Consolidated Section Summary — Pie Graph
  const pieChart = renderSeatingSummaryPieChart(report);
  const pieH = pieChart ? contentWidth * (pieChart.height / pieChart.width) : 0;

  if (pieChart) {
    if (y + pieH + 10 > pageHeight - 95) {
      doc.addPage();
      y = 40;
    }
    doc.addImage(pieChart.dataUrl, 'PNG', margin, y, contentWidth, pieH);
    y += pieH + 22;
  }

  // Prepared By & Noted By Signatories
  const sigY = y > pageHeight - 90 ? (doc.addPage(), 52) : y;

  const leftSigX = margin + 10;
  const rightSigX = margin + contentWidth / 2 + 24;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(110, 102, 94);
  doc.text('Prepared by:', leftSigX, sigY);
  doc.text('Noted by:', rightSigX, sigY);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(30, 27, 24);
  doc.text(report.preparedByName.toUpperCase(), leftSigX, sigY + 28);
  doc.text((report.notedByName || '____________________________').toUpperCase(), rightSigX, sigY + 28);

  doc.setDrawColor(160, 148, 136);
  doc.setLineWidth(0.6);
  doc.line(leftSigX, sigY + 32, leftSigX + 190, sigY + 32);
  doc.line(rightSigX, sigY + 32, rightSigX + 190, sigY + 32);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(92, 84, 78);
  doc.text(report.preparedByPosition, leftSigX, sigY + 44);
  doc.text(report.notedByPosition, rightSigX, sigY + 44);

  doc.save(`LIRC_Seating_Statistics_${sanitizeFileSlug(report.monthLabel)}${getReportFileSuffix(report)}.pdf`);
}

/**
 * 2. OFFICIAL WORD (.docx) EXPORT
 * Editable Microsoft Word document preserving official structure, formulas, and signatories.
 */
export async function exportSeatingStatisticsToWord(
  report: SeatingStatisticsReportData
): Promise<void> {
  const headerBanner = await loadHeaderBannerAssets();
  const hoursLabel = formatLibraryHours(report.averageLibraryHoursPerDay);

  const thinBorder = {
    style: BorderStyle.SINGLE,
    size: 4,
    color: 'D6C3A9',
  };
  const cellBorders = {
    top: thinBorder,
    bottom: thinBorder,
    left: thinBorder,
    right: thinBorder,
  };
  const noBorders = {
    top: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    bottom: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
  };

  function makeCell(
    text: string,
    opts?: { header?: boolean; right?: boolean; bold?: boolean; shaded?: string }
  ): TableCell {
    const isHeader = Boolean(opts?.header);
    return new TableCell({
      borders: cellBorders,
      shading: isHeader
        ? { fill: 'A83232', type: ShadingType.CLEAR, color: 'auto' }
        : opts?.shaded
        ? { fill: opts.shaded, type: ShadingType.CLEAR, color: 'auto' }
        : undefined,
      children: [
        new Paragraph({
          alignment: opts?.right ? AlignmentType.RIGHT : AlignmentType.LEFT,
          spacing: { before: 60, after: 60 },
          children: [
            new TextRun({
              text,
              bold: isHeader || Boolean(opts?.bold),
              size: isHeader ? 18 : 17,
              color: isHeader ? 'FFFFFF' : '332F2B',
              font: 'Calibri',
            }),
          ],
        }),
      ],
    });
  }

  const children: (Paragraph | Table)[] = [];

  if (headerBanner) {
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        indent: { left: -720, right: -720 },
        spacing: { before: 0, after: 160 },
        children: [
          new ImageRun({
            type: 'jpg',
            data: headerBanner.bytes,
            transformation: {
              width: 794,
              height: Math.round(794 * CJC_HEADER_ASPECT),
            },
          }),
        ],
      })
    );
  }

  children.push(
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
          text: report.reportTitle,
          bold: true,
          size: 23,
          color: '1E1B18',
          font: 'Calibri',
        }),
      ],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 40 },
      children: [
        new TextRun({
          text: `${report.semester}, SY: ${report.schoolYear}`,
          size: 19,
          color: '5C544E',
          font: 'Calibri',
        }),
      ],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: report.isAreaFiltered ? 60 : 200 },
      children: [
        new TextRun({
          text: report.monthLabel,
          bold: true,
          size: 20,
          color: 'A83232',
          font: 'Calibri',
        }),
      ],
    })
  );

  if (report.isAreaFiltered) {
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 180 },
        children: [
          new TextRun({
            text: `Areas Included: ${report.areaFilterLabel}`,
            bold: true,
            size: 18,
            color: '5C544E',
            font: 'Calibri',
          }),
        ],
      })
    );
  }

  // General Population Table
  children.push(
    new Paragraph({
      spacing: { before: 80, after: 80 },
      children: [
        new TextRun({
          text: 'GENERAL POPULATION & OPERATING SCHEDULE',
          bold: true,
          size: 19,
          color: 'A83232',
          font: 'Calibri',
        }),
      ],
    }),
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: [
        new TableRow({
          children: [
            makeCell('Total Student Population', { bold: true, shaded: 'FAF5EE' }),
            makeCell(report.totalStudentPopulation.toLocaleString(), { right: true, bold: true }),
            makeCell('Total Number of School Days', { bold: true, shaded: 'FAF5EE' }),
            makeCell(String(report.totalSchoolDays), { right: true, bold: true }),
          ],
        }),
        new TableRow({
          children: [
            makeCell('Total Faculty Population', { bold: true, shaded: 'FAF5EE' }),
            makeCell(report.totalFacultyPopulation.toLocaleString(), { right: true, bold: true }),
            makeCell('Total Library Hours per Day', { bold: true, shaded: 'FAF5EE' }),
            makeCell(hoursLabel, { right: true, bold: true }),
          ],
        }),
      ],
    })
  );

  // Per-Section Detailed Calculations (matching uploaded document structure)
  children.push(
    new Paragraph({
      spacing: { before: 220, after: 100 },
      children: [
        new TextRun({
          text: 'STATISTICAL REPORT PER LIBRARY SECTION',
          bold: true,
          size: 19,
          color: 'A83232',
          font: 'Calibri',
        }),
      ],
    })
  );

  for (const sec of report.sections) {
    const avgDayStr = formatStatDecimal(sec.averageUsersPerDay);
    const avgHrStr = formatStatDecimal(sec.averageUsersPerHour);
    const pctStr = `${formatStatDecimal(sec.studentUsagePercentage)}%`;

    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [
          new TableRow({
            children: [
              new TableCell({
                columnSpan: 2,
                borders: cellBorders,
                shading: { fill: 'F5EBDD', type: ShadingType.CLEAR, color: 'auto' },
                children: [
                  new Paragraph({
                    spacing: { before: 60, after: 60 },
                    children: [
                      new TextRun({
                        text: sec.subtitle ? `${sec.title} ${sec.subtitle}` : sec.title,
                        bold: true,
                        size: 19,
                        color: 'A83232',
                        font: 'Calibri',
                      }),
                      new TextRun({
                        text: `   —   Total No. of Users: ${sec.totalUsers.toLocaleString()}`,
                        bold: true,
                        size: 18,
                        color: '332F2B',
                        font: 'Calibri',
                      }),
                    ],
                  }),
                ],
              }),
            ],
          }),
          new TableRow({
            children: [
              makeCell(`${sec.totalUsers.toLocaleString()} ÷ ${report.totalSchoolDays}`, {
                shaded: 'FAF5EE',
              }),
              makeCell(`= ${avgDayStr} average no. of users in the ${sec.proseName} per day`, {
                bold: true,
              }),
            ],
          }),
          new TableRow({
            children: [
              makeCell(`${avgDayStr} ÷ ${hoursLabel}`, { shaded: 'FAF5EE' }),
              makeCell(`= ${avgHrStr} average no. of users in the ${sec.proseName} per hour`, {
                bold: true,
              }),
            ],
          }),
          new TableRow({
            children: [
              makeCell(`(${avgDayStr} ÷ ${report.totalStudentPopulation.toLocaleString()}) × 100`, {
                shaded: 'FAF5EE',
              }),
              makeCell(`= ${pctStr} of students were using the ${sec.proseName} per day`, {
                bold: true,
              }),
            ],
          }),
        ],
      }),
      new Paragraph({ spacing: { after: 120 }, children: [] })
    );
  }

  // Consolidated Section Summary — Pie Graph
  const wordPieChart = renderSeatingSummaryPieChart(report);
  if (wordPieChart) {
    children.push(
      new Paragraph({
        spacing: { before: 120, after: 80 },
        children: [
          new TextRun({
            text: 'CONSOLIDATED SECTION SUMMARY',
            bold: true,
            size: 19,
            color: 'A83232',
            font: 'Calibri',
          }),
        ],
      }),
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 120 },
        children: [
          new ImageRun({
            type: 'png',
            data: wordPieChart.bytes,
            transformation: {
              width: 620,
              height: Math.round(620 * (wordPieChart.height / wordPieChart.width)),
            },
          }),
        ],
      })
    );
  }

  // Prepared By / Noted By Signatory Block
  children.push(
    new Paragraph({ spacing: { before: 320 }, children: [] }),
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: [
        new TableRow({
          children: [
            new TableCell({
              borders: noBorders,
              children: [
                new Paragraph({
                  spacing: { after: 220 },
                  children: [
                    new TextRun({ text: 'Prepared by:', size: 18, color: '6E665E', font: 'Calibri' }),
                  ],
                }),
                new Paragraph({
                  spacing: { after: 30 },
                  children: [
                    new TextRun({
                      text: report.preparedByName.toUpperCase(),
                      bold: true,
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
              borders: noBorders,
              children: [
                new Paragraph({
                  spacing: { after: 220 },
                  children: [
                    new TextRun({ text: 'Noted by:', size: 18, color: '6E665E', font: 'Calibri' }),
                  ],
                }),
                new Paragraph({
                  spacing: { after: 30 },
                  children: [
                    new TextRun({
                      text: (report.notedByName || '____________________________').toUpperCase(),
                      bold: true,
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

  const doc = new Document({
    sections: [
      {
        properties: {
          page: { margin: { top: 0, right: 720, bottom: 720, left: 720 } },
        },
        children,
      },
    ],
  });

  const blob = await Packer.toBlob(doc);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `LIRC_Seating_Statistics_${sanitizeFileSlug(report.monthLabel)}${getReportFileSuffix(report)}.docx`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * 3. OFFICIAL EXCEL (.xlsx) EXPORT
 * Organized Excel workbook with live Excel formulas referencing Population, School Days, and Library Hours.
 */
export function exportSeatingStatisticsToExcel(report: SeatingStatisticsReportData): void {
  const wb = XLSX.utils.book_new();
  const ws: XLSX.WorkSheet = {};

  const setCell = (
    r: number,
    c: number,
    v: string | number,
    opts?: { f?: string; z?: string }
  ) => {
    const addr = XLSX.utils.encode_cell({ r, c });
    const cell: XLSX.CellObject =
      typeof v === 'number' ? { t: 'n', v } : { t: 's', v };
    if (opts?.f) cell.f = opts.f;
    if (opts?.z) cell.z = opts.z;
    ws[addr] = cell;
  };

  // Institutional Header (Rows 0..4)
  setCell(0, 0, report.institutionName.toUpperCase());
  setCell(1, 0, report.departmentName.toUpperCase());
  setCell(2, 0, report.reportTitle);
  setCell(3, 0, `${report.semester}, SY: ${report.schoolYear}`);
  setCell(4, 0, `Reporting Month: ${report.monthLabel}`);
  if (report.isAreaFiltered) {
    setCell(5, 0, `Areas Included: ${report.areaFilterLabel}`);
  }

  // General Population Information (Rows 6..10 -> Excel rows 7..11)
  // B8 (r=7,c=1) = Student Pop (live sum of the 5 sections in this month when unfiltered: B15:B19; preserved month total when filtered)
  // B9 (r=8,c=1) = Faculty Pop (overall faculty observed in this month)
  // B10 (r=9,c=1) = Total School Days
  // B11 (r=10,c=1) = Library Hours per Day
  const firstSecRow = 14; // 0-indexed -> Excel row 15
  const firstExcelRow = firstSecRow + 1;
  const lastExcelRow = firstSecRow + report.sections.length;

  setCell(6, 0, 'GENERAL POPULATION & SCHEDULE SUMMARY (AUTOMATICALLY COMPUTED)');
  setCell(7, 0, 'Total Student Population (Month Summary)');
  setCell(
    7,
    1,
    report.totalStudentPopulation,
    report.isAreaFiltered
      ? { z: '#,##0' }
      : {
          f: `SUM(B${firstExcelRow}:B${lastExcelRow})`,
          z: '#,##0',
        }
  );

  setCell(8, 0, 'Total Faculty Population (Month Summary)');
  setCell(8, 1, report.totalFacultyPopulation, { z: '#,##0' });

  setCell(9, 0, 'Total Number of School Days');
  setCell(9, 1, report.totalSchoolDays, { z: '#,##0' });

  setCell(10, 0, 'Total Number of Library Hours per Day');
  setCell(10, 1, Number(report.averageLibraryHoursPerDay.toFixed(2)), { z: '0.##' });

  // Consolidated Section Table with Live Excel Formulas (Header at Row 12 -> Excel Row 13)
  setCell(12, 0, 'STATISTICAL SUMMARY BY LIBRARY SECTION');
  setCell(13, 0, 'Library Section');
  setCell(13, 1, 'Total Number of Users');
  setCell(13, 2, 'Average Users per Day');
  setCell(13, 3, 'Average Users per Hour');
  setCell(13, 4, '% of Students Using Section / Day');

  report.sections.forEach((sec, idx) => {
    const r = firstSecRow + idx;
    const excelRow = r + 1;
    const label = sec.subtitle
      ? `${sec.proseName} (Circulation & Periodicals)`
      : sec.proseName;

    setCell(r, 0, label);
    setCell(r, 1, sec.totalUsers, { z: '#,##0' });
    setCell(r, 2, Number(sec.averageUsersPerDay.toFixed(2)), {
      f: `IF($B$10>0, B${excelRow}/$B$10, 0)`,
      z: '#,##0.00',
    });
    setCell(r, 3, Number(sec.averageUsersPerHour.toFixed(2)), {
      f: `IF($B$11>0, C${excelRow}/$B$11, 0)`,
      z: '#,##0.00',
    });
    setCell(r, 4, Number((sec.studentUsagePercentage / 100).toFixed(6)), {
      f: `IF($B$8>0, C${excelRow}/$B$8, 0)`,
      z: '0.00%',
    });
  });

  // Overall Total Row
  const totalRow = firstSecRow + report.sections.length;
  const totalExcelRow = totalRow + 1;

  const excelTotalLabel = report.isAreaFiltered
    ? `SELECTED ${report.sections.length === 1 ? 'SECTION' : `SECTIONS (${report.sections.length})`} TOTAL`
    : 'OVERALL TOTAL (ALL 5 SECTIONS)';

  setCell(totalRow, 0, excelTotalLabel);
  setCell(totalRow, 1, report.grandTotalUsers, {
    f: `SUM(B${firstExcelRow}:B${lastExcelRow})`,
    z: '#,##0',
  });
  setCell(totalRow, 2, Number(report.grandAverageUsersPerDay.toFixed(2)), {
    f: `IF($B$10>0, B${totalExcelRow}/$B$10, 0)`,
    z: '#,##0.00',
  });
  setCell(totalRow, 3, Number(report.grandAverageUsersPerHour.toFixed(2)), {
    f: `IF($B$11>0, C${totalExcelRow}/$B$11, 0)`,
    z: '#,##0.00',
  });
  setCell(totalRow, 4, Number((report.grandStudentUsagePercentage / 100).toFixed(6)), {
    f: `IF($B$8>0, C${totalExcelRow}/$B$8, 0)`,
    z: '0.00%',
  });

  // Individual Section Breakdown Blocks (mirroring reference layout)
  let curRow = totalRow + 2;
  setCell(curRow, 0, 'INDIVIDUAL SECTION BREAKDOWN');
  curRow += 1;

  report.sections.forEach((sec, idx) => {
    const summaryExcelRow = firstSecRow + idx + 1;
    setCell(curRow, 0, sec.subtitle ? `${sec.title} ${sec.subtitle}` : sec.title);
    curRow += 1;

    setCell(curRow, 0, 'Total No. of Users');
    setCell(curRow, 1, sec.totalUsers, { f: `B${summaryExcelRow}`, z: '#,##0' });
    curRow += 1;

    setCell(curRow, 0, `Average No. of Users in ${sec.proseName} per Day`);
    setCell(curRow, 1, Number(sec.averageUsersPerDay.toFixed(2)), {
      f: `C${summaryExcelRow}`,
      z: '#,##0.00',
    });
    setCell(curRow, 2, `= Total Users / ${report.totalSchoolDays} School Days`);
    curRow += 1;

    setCell(curRow, 0, `Average No. of Users in ${sec.proseName} per Hour`);
    setCell(curRow, 1, Number(sec.averageUsersPerHour.toFixed(2)), {
      f: `D${summaryExcelRow}`,
      z: '#,##0.00',
    });
    setCell(
      curRow,
      2,
      `= Avg Users per Day / ${formatLibraryHours(report.averageLibraryHoursPerDay)} Library Hours`
    );
    curRow += 1;

    setCell(curRow, 0, `% of Students Using ${sec.proseName} per Day`);
    setCell(curRow, 1, Number((sec.studentUsagePercentage / 100).toFixed(6)), {
      f: `E${summaryExcelRow}`,
      z: '0.00%',
    });
    setCell(
      curRow,
      2,
      `= (Avg Users per Day / ${report.totalStudentPopulation.toLocaleString()} Students) * 100`
    );
    curRow += 2;
  });

  // Signatories Block
  setCell(curRow, 0, 'Prepared by:');
  setCell(curRow, 2, 'Noted by:');
  curRow += 1;
  setCell(curRow, 0, report.preparedByName.toUpperCase());
  setCell(curRow, 2, (report.notedByName || '').toUpperCase());
  curRow += 1;
  setCell(curRow, 0, report.preparedByPosition);
  setCell(curRow, 2, report.notedByPosition);
  curRow += 2;
  setCell(curRow, 0, `Generated on: ${report.generatedAt}`);

  ws['!ref'] = XLSX.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: curRow, c: 4 },
  });
  ws['!cols'] = [
    { wch: 46 },
    { wch: 22 },
    { wch: 26 },
    { wch: 24 },
    { wch: 30 },
  ];

  XLSX.utils.book_append_sheet(wb, ws, 'Seating Statistics');

  // Sheet 2: Schedule & Exclusion Audit Trail
  const auditRows: (string | number)[][] = [
    ['SCHEDULE & EXCLUSION AUDIT — ' + report.monthLabel.toUpperCase()],
    [],
    ['Base Daily Operating Hours (Configured Time Intervals)', report.baseDailyOperatingHours],
    ['Eligible School Days in Month', report.totalSchoolDays],
    ['Total Eligible Operating Hours in Month', Number(report.totalEligibleHours.toFixed(2))],
    ['Average Library Hours per Day', Number(report.averageLibraryHoursPerDay.toFixed(2))],
    ['Excluded Full Days (No Classes / Closures)', report.excludedWholeDays.length],
    ['Days with Partial Hour Exclusions', report.daysWithPartialClosures],
    ['Total Partial Closure Hours Subtracted', Number(report.excludedPartialHoursTotal.toFixed(2))],
    ['Eligible 30-Min Records Included', report.totalEligibleRecordsProcessed],
    ['Excluded-Slot Records Omitted (Preserved in DB)', report.totalExcludedRecordsOmitted],
    [],
    ['EXCLUDED FULL DATES IN REPORTING MONTH'],
    ['Date', 'Exclusion Reason'],
    ...(report.excludedWholeDays.length > 0
      ? report.excludedWholeDays.map((d) => [d.date, d.reason])
      : [['None', 'No full-day closures or no-class dates excluded this month']]),
  ];
  const wsAudit = XLSX.utils.aoa_to_sheet(auditRows);
  wsAudit['!cols'] = [{ wch: 46 }, { wch: 42 }];
  XLSX.utils.book_append_sheet(wb, wsAudit, 'Schedule & Exclusions');

  XLSX.writeFile(wb, `LIRC_Seating_Statistics_${sanitizeFileSlug(report.monthLabel)}${getReportFileSuffix(report)}.xlsx`);
}

// =============================================================================
// LIRC SEATING STATISTICS REPORT BY USER (CONSOLIDATED STUDENTS & FACULTY ONLY)
// =============================================================================

function renderSeatingByUserPieChart(
  report: SeatingStatisticsByUserReportData
): RenderedPieChart | null {
  if (typeof document === 'undefined') return null;

  const width = 1060;
  const height = 400;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = '#D6C3A9';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, width - 2, height - 2);

  ctx.fillStyle = '#FAF5EE';
  ctx.fillRect(2, 2, width - 4, 48);
  ctx.strokeStyle = '#E6D7C3';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(2, 50);
  ctx.lineTo(width - 2, 50);
  ctx.stroke();

  ctx.fillStyle = '#A83232';
  ctx.font = 'bold 18px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('CONSOLIDATED USER SUMMARY — STUDENTS VS. FACULTY DISTRIBUTION', 24, 33);

  ctx.fillStyle = '#5C544E';
  ctx.font = '600 15px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(`Total Library Users: ${report.combinedTotalUsers.toLocaleString()}`, width - 24, 32);

  const cx = 220;
  const cy = 226;
  const radius = 148;
  const total = report.combinedTotalUsers;
  const groups = [report.students, report.faculty];

  if (total <= 0) {
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = '#F5EBDD';
    ctx.fill();
    ctx.strokeStyle = '#D6C3A9';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.fillStyle = '#6E665E';
    ctx.font = 'bold 17px system-ui, -apple-system, Segoe UI, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('No Recorded Data', cx, cy + 6);
  } else {
    const nonZero = groups.filter((g) => g.totalUsers > 0);
    let startAngle = -Math.PI / 2;

    nonZero.forEach((grp) => {
      const share = grp.totalUsers / total;
      const sweep = share * Math.PI * 2;
      const color = OFFICIAL_USER_GROUP_COLORS[grp.key];

      ctx.beginPath();
      if (nonZero.length === 1) {
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      } else {
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, radius, startAngle, startAngle + sweep);
        ctx.closePath();
      }
      ctx.fillStyle = color;
      ctx.fill();

      if (nonZero.length > 1) {
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 3;
        ctx.stroke();
      }

      if (share >= 0.06) {
        const midAngle = nonZero.length === 1 ? -Math.PI / 2 : startAngle + sweep / 2;
        const labelRadius = nonZero.length === 1 ? 0 : radius * 0.6;
        const lx = cx + Math.cos(midAngle) * labelRadius;
        const ly = cy + Math.sin(midAngle) * labelRadius;

        ctx.fillStyle = '#FFFFFF';
        ctx.font = 'bold 20px system-ui, -apple-system, Segoe UI, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${(share * 100).toFixed(1)}%`, lx, ly);
      }

      startAngle += sweep;
    });
  }

  // Right-side legend
  const legendX = 420;
  const legendW = width - legendX - 24;
  let ly = 84;
  const rowH = 92;
  ctx.textBaseline = 'alphabetic';

  groups.forEach((grp) => {
    const color = OFFICIAL_USER_GROUP_COLORS[grp.key];
    const sharePct = total > 0 ? (grp.totalUsers / total) * 100 : 0;

    ctx.fillStyle = '#FAF5EE';
    ctx.fillRect(legendX, ly, legendW, rowH - 12);
    ctx.strokeStyle = '#E6D7C3';
    ctx.lineWidth = 1.2;
    ctx.strokeRect(legendX, ly, legendW, rowH - 12);

    ctx.fillStyle = color;
    ctx.fillRect(legendX + 14, ly + 14, 18, 52);

    ctx.fillStyle = '#1E1B18';
    ctx.font = 'bold 17px system-ui, -apple-system, Segoe UI, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(grp.title, legendX + 44, ly + 31);

    ctx.fillStyle = '#5C544E';
    ctx.font = 'normal 13.5px system-ui, -apple-system, Segoe UI, sans-serif';
    ctx.fillText(
      `Avg/Day: ${formatStatDecimal(grp.averageUsersPerDay)}   •   Avg/Hour: ${formatStatDecimal(
        grp.averageUsersPerHour
      )}`,
      legendX + 44,
      ly + 52
    );
    ctx.fillText(
      `Daily Usage: ${formatStatDecimal(grp.dailyUsagePercentage)}%   •   Hourly Usage: ${formatStatDecimal(
        grp.hourlyUsagePercentage
      )}%`,
      legendX + 44,
      ly + 70
    );

    ctx.fillStyle = color;
    ctx.font = 'bold 18px system-ui, -apple-system, Segoe UI, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(
      `${grp.totalUsers.toLocaleString()} (${sharePct.toFixed(1)}%)`,
      legendX + legendW - 16,
      ly + 33
    );

    ly += rowH;
  });

  // Combined Total Bar
  const footerY = ly + 8;
  ctx.fillStyle = '#F5EBDD';
  ctx.fillRect(legendX, footerY, legendW, 50);
  ctx.strokeStyle = '#D6C3A9';
  ctx.lineWidth = 1.5;
  ctx.strokeRect(legendX, footerY, legendW, 50);

  ctx.fillStyle = '#1E1B18';
  ctx.font = 'bold 15px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText('CONSOLIDATED TOTAL (STUDENTS + FACULTY)', legendX + 16, footerY + 30);

  ctx.fillStyle = '#A83232';
  ctx.font = 'bold 15.5px system-ui, -apple-system, Segoe UI, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(
    `${report.combinedTotalUsers.toLocaleString()} users  •  ${formatStatDecimal(
      report.combinedAverageUsersPerDay
    )}/day  •  ${formatStatDecimal(report.combinedAverageUsersPerHour)}/hr`,
    legendX + legendW - 16,
    footerY + 30
  );

  const dataUrl = canvas.toDataURL('image/png');
  return {
    dataUrl,
    bytes: dataUrlToBytes(dataUrl),
    width,
    height,
  };
}

/**
 * 1. OFFICIAL PDF (.pdf) EXPORT — BY USER (STUDENTS & FACULTY CONSOLIDATED)
 */
export async function exportSeatingStatisticsByUserToPDF(
  report: SeatingStatisticsByUserReportData
): Promise<void> {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 40;
  const contentWidth = pageWidth - margin * 2;
  const headerBanner = await loadHeaderBannerAssets();

  // Full-bleed CJC header banner across upper edges
  let y = 0;
  if (headerBanner) {
    try {
      const headerH = pageWidth * CJC_HEADER_ASPECT;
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
  doc.text(report.departmentName.toUpperCase(), pageWidth / 2, y + 6, { align: 'center' });
  doc.text(report.reportTitle, pageWidth / 2, y + 22, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(92, 84, 78);
  doc.text(
    `${report.semester}, SY: ${report.schoolYear}   |   Reporting Period: ${report.monthLabel}`,
    pageWidth / 2,
    y + 36,
    { align: 'center' }
  );

  y += 46;
  doc.setDrawColor(214, 195, 169);
  doc.setLineWidth(1);
  doc.line(margin, y, pageWidth - margin, y);
  y += 14;

  // General Population & Operating Schedule Box
  doc.setFillColor(250, 245, 238);
  doc.setDrawColor(230, 215, 195);
  doc.roundedRect(margin, y, contentWidth, 64, 5, 5, 'FD');

  const colLeftX = margin + 14;
  const colRightX = margin + contentWidth / 2 + 12;
  const valLeftX = margin + contentWidth / 2 - 14;
  const valRightX = pageWidth - margin - 14;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(168, 50, 50);
  doc.text('GENERAL POPULATION & SCHEDULE INFORMATION', colLeftX, y + 15);

  doc.setFontSize(9);
  doc.setTextColor(51, 47, 43);
  doc.setFont('helvetica', 'normal');
  doc.text('Students:', colLeftX, y + 34);
  doc.setFont('helvetica', 'bold');
  doc.text(report.totalStudentPopulation.toLocaleString(), valLeftX, y + 34, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.text('Faculty:', colLeftX, y + 50);
  doc.setFont('helvetica', 'bold');
  doc.text(report.totalFacultyPopulation.toLocaleString(), valLeftX, y + 50, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.text('Total No. of School Days:', colRightX, y + 34);
  doc.setFont('helvetica', 'bold');
  doc.text(String(report.totalSchoolDays), valRightX, y + 34, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.text('Total No. of Library Hours per Day:', colRightX, y + 50);
  doc.setFont('helvetica', 'bold');
  doc.text(formatLibraryHours(report.averageLibraryHoursPerDay), valRightX, y + 50, {
    align: 'right',
  });

  y += 80;

  // Consolidated Students & Faculty 4-Formula Cards (side by side)
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(51, 47, 43);
  doc.text('CONSOLIDATED STATISTICAL COMPUTATIONS BY USER TYPE', margin, y);
  y += 10;

  const hoursLabel = formatLibraryHours(report.averageLibraryHoursPerDay);
  const gap = 14;
  const cardW = (contentWidth - gap) / 2;
  const cardH = 146;
  const userGroups = [report.students, report.faculty];

  userGroups.forEach((grp, idx) => {
    const cardX = margin + idx * (cardW + gap);
    const isFaculty = grp.key === 'faculty';

    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(214, 195, 169);
    doc.setLineWidth(0.8);
    doc.roundedRect(cardX, y, cardW, cardH, 5, 5, 'FD');

    doc.setFillColor(245, 235, 221);
    doc.roundedRect(cardX, y, cardW, 26, 5, 5, 'F');
    doc.rect(cardX, y + 16, cardW, 10, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    if (isFaculty) {
      doc.setTextColor(46, 90, 68);
    } else {
      doc.setTextColor(168, 50, 50);
    }
    doc.text(grp.title, cardX + 10, y + 17);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(51, 47, 43);
    doc.text(`Total Users: ${grp.totalUsers.toLocaleString()}`, cardX + cardW - 10, y + 17, {
      align: 'right',
    });

    const fracX = cardX + 10;
    const fracW = 54;
    const eqX = fracX + fracW + 8;

    const drawFormulaRow = (
      rowY: number,
      num: string,
      den: string,
      resultVal: string,
      desc: string
    ) => {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(7.6);
      doc.setTextColor(51, 47, 43);
      doc.text(num, fracX + fracW / 2, rowY - 3, { align: 'center' });
      doc.setDrawColor(110, 102, 94);
      doc.setLineWidth(0.6);
      doc.line(fracX + 4, rowY, fracX + fracW - 4, rowY);
      doc.setFont('helvetica', 'normal');
      doc.text(den, fracX + fracW / 2, rowY + 8, { align: 'center' });

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      if (isFaculty) {
        doc.setTextColor(46, 90, 68);
      } else {
        doc.setTextColor(168, 50, 50);
      }
      doc.text(`= ${resultVal}`, eqX, rowY + 2);

      const resWidth = doc.getTextWidth(`= ${resultVal} `);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.4);
      doc.setTextColor(71, 64, 58);
      doc.text(desc, eqX + resWidth + 1, rowY + 2);
    };

    const avgDayStr = formatStatDecimal(grp.averageUsersPerDay);
    const avgHrStr = formatStatDecimal(grp.averageUsersPerHour);
    const pctDayStr = `${formatStatDecimal(grp.dailyUsagePercentage)}%`;
    const pctHrStr = `${formatStatDecimal(grp.hourlyUsagePercentage)}%`;

    drawFormulaRow(
      y + 44,
      grp.totalUsers.toLocaleString(),
      String(report.totalSchoolDays),
      avgDayStr,
      'avg. users / day'
    );
    drawFormulaRow(y + 72, avgDayStr, hoursLabel, avgHrStr, 'avg. users / hour');
    drawFormulaRow(
      y + 100,
      avgDayStr,
      grp.population.toLocaleString(),
      pctDayStr,
      `of ${grp.proseLabel} / day`
    );
    drawFormulaRow(
      y + 128,
      avgHrStr,
      grp.population.toLocaleString(),
      pctHrStr,
      `of ${grp.proseLabel} / hour`
    );
  });

  y += cardH + 20;

  // Consolidated Users Pie Graph
  const pieChart = renderSeatingByUserPieChart(report);
  if (pieChart) {
    const pieH = contentWidth * (pieChart.height / pieChart.width);
    if (y + pieH + 10 > pageHeight - 95) {
      doc.addPage();
      y = 40;
    }
    doc.addImage(pieChart.dataUrl, 'PNG', margin, y, contentWidth, pieH);
    y += pieH + 24;
  }

  // Prepared By & Noted By Signatories
  const sigY = y > pageHeight - 90 ? (doc.addPage(), 52) : y;
  const leftSigX = margin + 10;
  const rightSigX = margin + contentWidth / 2 + 24;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(110, 102, 94);
  doc.text('Prepared by:', leftSigX, sigY);
  doc.text('Noted by:', rightSigX, sigY);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(30, 27, 24);
  doc.text(report.preparedByName.toUpperCase(), leftSigX, sigY + 28);
  doc.text((report.notedByName || '____________________________').toUpperCase(), rightSigX, sigY + 28);

  doc.setDrawColor(160, 148, 136);
  doc.setLineWidth(0.6);
  doc.line(leftSigX, sigY + 32, leftSigX + 190, sigY + 32);
  doc.line(rightSigX, sigY + 32, rightSigX + 190, sigY + 32);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(92, 84, 78);
  doc.text(report.preparedByPosition, leftSigX, sigY + 44);
  doc.text(report.notedByPosition, rightSigX, sigY + 44);

  doc.save(`LIRC_Seating_Statistics_By_User_${sanitizeFileSlug(report.monthLabel)}.pdf`);
}

/**
 * 2. OFFICIAL WORD (.docx) EXPORT — BY USER (STUDENTS & FACULTY CONSOLIDATED)
 */
export async function exportSeatingStatisticsByUserToWord(
  report: SeatingStatisticsByUserReportData
): Promise<void> {
  const headerBanner = await loadHeaderBannerAssets();
  const hoursLabel = formatLibraryHours(report.averageLibraryHoursPerDay);

  const thinBorder = {
    style: BorderStyle.SINGLE,
    size: 4,
    color: 'D6C3A9',
  };
  const cellBorders = {
    top: thinBorder,
    bottom: thinBorder,
    left: thinBorder,
    right: thinBorder,
  };
  const noBorders = {
    top: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    bottom: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    left: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
    right: { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' },
  };

  function makeCell(
    text: string,
    opts?: { right?: boolean; bold?: boolean; shaded?: string }
  ): TableCell {
    return new TableCell({
      borders: cellBorders,
      shading: opts?.shaded
        ? { fill: opts.shaded, type: ShadingType.CLEAR, color: 'auto' }
        : undefined,
      children: [
        new Paragraph({
          alignment: opts?.right ? AlignmentType.RIGHT : AlignmentType.LEFT,
          spacing: { before: 60, after: 60 },
          children: [
            new TextRun({
              text,
              bold: Boolean(opts?.bold),
              size: 17,
              color: '332F2B',
              font: 'Calibri',
            }),
          ],
        }),
      ],
    });
  }

  const children: (Paragraph | Table)[] = [];

  if (headerBanner) {
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        indent: { left: -720, right: -720 },
        spacing: { before: 0, after: 160 },
        children: [
          new ImageRun({
            type: 'jpg',
            data: headerBanner.bytes,
            transformation: {
              width: 794,
              height: Math.round(794 * CJC_HEADER_ASPECT),
            },
          }),
        ],
      })
    );
  }

  children.push(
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
          text: report.reportTitle,
          bold: true,
          size: 23,
          color: '1E1B18',
          font: 'Calibri',
        }),
      ],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 40 },
      children: [
        new TextRun({
          text: `${report.semester}, SY: ${report.schoolYear}`,
          size: 19,
          color: '5C544E',
          font: 'Calibri',
        }),
      ],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 200 },
      children: [
        new TextRun({
          text: report.monthLabel,
          bold: true,
          size: 20,
          color: 'A83232',
          font: 'Calibri',
        }),
      ],
    })
  );

  // General Population Table
  children.push(
    new Paragraph({
      spacing: { before: 80, after: 80 },
      children: [
        new TextRun({
          text: 'GENERAL POPULATION & OPERATING SCHEDULE',
          bold: true,
          size: 19,
          color: 'A83232',
          font: 'Calibri',
        }),
      ],
    }),
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: [
        new TableRow({
          children: [
            makeCell('Students', { bold: true, shaded: 'FAF5EE' }),
            makeCell(report.totalStudentPopulation.toLocaleString(), { right: true, bold: true }),
            makeCell('Total No. of School Days', { bold: true, shaded: 'FAF5EE' }),
            makeCell(String(report.totalSchoolDays), { right: true, bold: true }),
          ],
        }),
        new TableRow({
          children: [
            makeCell('Faculty', { bold: true, shaded: 'FAF5EE' }),
            makeCell(report.totalFacultyPopulation.toLocaleString(), { right: true, bold: true }),
            makeCell('Total No. of Library Hours per Day', { bold: true, shaded: 'FAF5EE' }),
            makeCell(hoursLabel, { right: true, bold: true }),
          ],
        }),
      ],
    })
  );

  // Students & Faculty 4-Formula Tables
  children.push(
    new Paragraph({
      spacing: { before: 220, after: 100 },
      children: [
        new TextRun({
          text: 'CONSOLIDATED REPORT — STUDENTS & FACULTY',
          bold: true,
          size: 19,
          color: 'A83232',
          font: 'Calibri',
        }),
      ],
    })
  );

  for (const grp of [report.students, report.faculty]) {
    const avgDayStr = formatStatDecimal(grp.averageUsersPerDay);
    const avgHrStr = formatStatDecimal(grp.averageUsersPerHour);
    const pctDayStr = `${formatStatDecimal(grp.dailyUsagePercentage)}%`;
    const pctHrStr = `${formatStatDecimal(grp.hourlyUsagePercentage)}%`;

    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [
          new TableRow({
            children: [
              new TableCell({
                columnSpan: 2,
                borders: cellBorders,
                shading: { fill: 'F5EBDD', type: ShadingType.CLEAR, color: 'auto' },
                children: [
                  new Paragraph({
                    spacing: { before: 60, after: 60 },
                    children: [
                      new TextRun({
                        text: grp.title,
                        bold: true,
                        size: 20,
                        color: grp.key === 'faculty' ? '2E5A44' : 'A83232',
                        font: 'Calibri',
                      }),
                      new TextRun({
                        text: `   —   Total No. of Library Users: ${grp.totalUsers.toLocaleString()}`,
                        bold: true,
                        size: 18,
                        color: '332F2B',
                        font: 'Calibri',
                      }),
                    ],
                  }),
                ],
              }),
            ],
          }),
          new TableRow({
            children: [
              makeCell(`${grp.totalUsers.toLocaleString()} ÷ ${report.totalSchoolDays}`, {
                shaded: 'FAF5EE',
              }),
              makeCell(`= ${avgDayStr} average no. of users per day`, { bold: true }),
            ],
          }),
          new TableRow({
            children: [
              makeCell(`${avgDayStr} ÷ ${hoursLabel}`, { shaded: 'FAF5EE' }),
              makeCell(`= ${avgHrStr} average no. of users per hour`, { bold: true }),
            ],
          }),
          new TableRow({
            children: [
              makeCell(`(${avgDayStr} ÷ ${grp.population.toLocaleString()}) × 100`, {
                shaded: 'FAF5EE',
              }),
              makeCell(`= ${pctDayStr} of ${grp.proseLabel} used the library per day`, {
                bold: true,
              }),
            ],
          }),
          new TableRow({
            children: [
              makeCell(`(${avgHrStr} ÷ ${grp.population.toLocaleString()}) × 100`, {
                shaded: 'FAF5EE',
              }),
              makeCell(`= ${pctHrStr} of ${grp.proseLabel} used the library per hour`, {
                bold: true,
              }),
            ],
          }),
        ],
      }),
      new Paragraph({ spacing: { after: 140 }, children: [] })
    );
  }

  // Pie Chart in Word
  const wordPie = renderSeatingByUserPieChart(report);
  if (wordPie) {
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { before: 80, after: 140 },
        children: [
          new ImageRun({
            type: 'png',
            data: wordPie.bytes,
            transformation: {
              width: 620,
              height: Math.round(620 * (wordPie.height / wordPie.width)),
            },
          }),
        ],
      })
    );
  }

  // Prepared By / Noted By Signatory Block
  children.push(
    new Paragraph({ spacing: { before: 260 }, children: [] }),
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: [
        new TableRow({
          children: [
            new TableCell({
              borders: noBorders,
              children: [
                new Paragraph({
                  spacing: { after: 220 },
                  children: [
                    new TextRun({ text: 'Prepared by:', size: 18, color: '6E665E', font: 'Calibri' }),
                  ],
                }),
                new Paragraph({
                  spacing: { after: 30 },
                  children: [
                    new TextRun({
                      text: report.preparedByName.toUpperCase(),
                      bold: true,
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
              borders: noBorders,
              children: [
                new Paragraph({
                  spacing: { after: 220 },
                  children: [
                    new TextRun({ text: 'Noted by:', size: 18, color: '6E665E', font: 'Calibri' }),
                  ],
                }),
                new Paragraph({
                  spacing: { after: 30 },
                  children: [
                    new TextRun({
                      text: (report.notedByName || '____________________________').toUpperCase(),
                      bold: true,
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

  const doc = new Document({
    sections: [
      {
        properties: {
          page: { margin: { top: 0, right: 720, bottom: 720, left: 720 } },
        },
        children,
      },
    ],
  });

  const blob = await Packer.toBlob(doc);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `LIRC_Seating_Statistics_By_User_${sanitizeFileSlug(report.monthLabel)}.docx`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/**
 * 3. OFFICIAL EXCEL (.xlsx) EXPORT — BY USER (STUDENTS & FACULTY CONSOLIDATED)
 */
export function exportSeatingStatisticsByUserToExcel(
  report: SeatingStatisticsByUserReportData
): void {
  const wb = XLSX.utils.book_new();
  const ws: XLSX.WorkSheet = {};

  const setCell = (
    r: number,
    c: number,
    v: string | number,
    opts?: { f?: string; z?: string }
  ) => {
    const addr = XLSX.utils.encode_cell({ r, c });
    const cell: XLSX.CellObject =
      typeof v === 'number' ? { t: 'n', v } : { t: 's', v };
    if (opts?.f) cell.f = opts.f;
    if (opts?.z) cell.z = opts.z;
    ws[addr] = cell;
  };

  setCell(0, 0, report.institutionName.toUpperCase());
  setCell(1, 0, report.departmentName.toUpperCase());
  setCell(2, 0, report.reportTitle);
  setCell(3, 0, `${report.semester}, SY: ${report.schoolYear}`);
  setCell(4, 0, `Reporting Month: ${report.monthLabel}`);

  // B8 = Students Pop (B15), B9 = Faculty Pop (B16), B10 = School Days, B11 = Library Hours/Day
  setCell(6, 0, 'GENERAL POPULATION & SCHEDULE SUMMARY (AUTOMATICALLY COMPUTED)');
  setCell(7, 0, 'Students (Month Summary)');
  setCell(7, 1, report.totalStudentPopulation, { f: 'B15', z: '#,##0' });

  setCell(8, 0, 'Faculty (Month Summary)');
  setCell(8, 1, report.totalFacultyPopulation, { f: 'B16', z: '#,##0' });

  setCell(9, 0, 'Total Number of School Days');
  setCell(9, 1, report.totalSchoolDays, { z: '#,##0' });

  setCell(10, 0, 'Total Number of Library Hours per Day');
  setCell(10, 1, Number(report.averageLibraryHoursPerDay.toFixed(2)), { z: '0.##' });

  // Consolidated Students & Faculty Table (Row 13 Header -> Row 14 = Excel 15 Students, Row 15 = Excel 16 Faculty)
  setCell(12, 0, 'CONSOLIDATED SEATING STATISTICS BY USER TYPE');
  setCell(13, 0, 'User Type');
  setCell(13, 1, 'Total No. of Library Users');
  setCell(13, 2, 'Average Users / Day');
  setCell(13, 3, 'Average Users / Hour');
  setCell(13, 4, '% Used Library / Day');
  setCell(13, 5, '% Used Library / Hour');

  // Row 14 (Excel Row 15): Students
  setCell(14, 0, 'STUDENTS');
  setCell(14, 1, report.students.totalUsers, { z: '#,##0' });
  setCell(14, 2, Number(report.students.averageUsersPerDay.toFixed(2)), {
    f: 'IF($B$10>0, B15/$B$10, 0)',
    z: '#,##0.00',
  });
  setCell(14, 3, Number(report.students.averageUsersPerHour.toFixed(2)), {
    f: 'IF($B$11>0, C15/$B$11, 0)',
    z: '#,##0.00',
  });
  setCell(14, 4, Number((report.students.dailyUsagePercentage / 100).toFixed(6)), {
    f: 'IF($B$8>0, C15/$B$8, 0)',
    z: '0.00%',
  });
  setCell(14, 5, Number((report.students.hourlyUsagePercentage / 100).toFixed(6)), {
    f: 'IF($B$8>0, D15/$B$8, 0)',
    z: '0.00%',
  });

  // Row 15 (Excel Row 16): Faculty
  setCell(15, 0, 'FACULTY');
  setCell(15, 1, report.faculty.totalUsers, { z: '#,##0' });
  setCell(15, 2, Number(report.faculty.averageUsersPerDay.toFixed(2)), {
    f: 'IF($B$10>0, B16/$B$10, 0)',
    z: '#,##0.00',
  });
  setCell(15, 3, Number(report.faculty.averageUsersPerHour.toFixed(2)), {
    f: 'IF($B$11>0, C16/$B$11, 0)',
    z: '#,##0.00',
  });
  setCell(15, 4, Number((report.faculty.dailyUsagePercentage / 100).toFixed(6)), {
    f: 'IF($B$9>0, C16/$B$9, 0)',
    z: '0.00%',
  });
  setCell(15, 5, Number((report.faculty.hourlyUsagePercentage / 100).toFixed(6)), {
    f: 'IF($B$9>0, D16/$B$9, 0)',
    z: '0.00%',
  });

  // Row 16 (Excel Row 17): Consolidated Total
  setCell(16, 0, 'CONSOLIDATED TOTAL (STUDENTS + FACULTY)');
  setCell(16, 1, report.combinedTotalUsers, { f: 'SUM(B15:B16)', z: '#,##0' });
  setCell(16, 2, Number(report.combinedAverageUsersPerDay.toFixed(2)), {
    f: 'IF($B$10>0, B17/$B$10, 0)',
    z: '#,##0.00',
  });
  setCell(16, 3, Number(report.combinedAverageUsersPerHour.toFixed(2)), {
    f: 'IF($B$11>0, C17/$B$11, 0)',
    z: '#,##0.00',
  });

  // Signatories
  setCell(19, 0, 'Prepared by:');
  setCell(19, 2, 'Noted by:');
  setCell(20, 0, report.preparedByName.toUpperCase());
  setCell(20, 2, (report.notedByName || '').toUpperCase());
  setCell(21, 0, report.preparedByPosition);
  setCell(21, 2, report.notedByPosition);

  ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: 22, c: 5 } });
  ws['!cols'] = [
    { wch: 44 },
    { wch: 24 },
    { wch: 22 },
    { wch: 22 },
    { wch: 22 },
    { wch: 22 },
  ];
  XLSX.utils.book_append_sheet(wb, ws, 'Seating Statistics by User');

  // Sheet 2: Schedule & Exclusion Audit
  const auditRows: (string | number)[][] = [
    ['SCHEDULE & EXCLUSION AUDIT — ' + report.monthLabel.toUpperCase()],
    [],
    ['Base Daily Operating Hours (Configured Time Intervals)', report.baseDailyOperatingHours],
    ['Eligible School Days in Month', report.totalSchoolDays],
    ['Total Eligible Operating Hours in Month', Number(report.totalEligibleHours.toFixed(2))],
    ['Average Library Hours per Day', Number(report.averageLibraryHoursPerDay.toFixed(2))],
    ['Excluded Full Days (No Classes / Closures)', report.excludedWholeDays.length],
    ['Days with Partial Hour Exclusions', report.daysWithPartialClosures],
    ['Total Partial Closure Hours Subtracted', Number(report.excludedPartialHoursTotal.toFixed(2))],
    ['Eligible 30-Min Records Included', report.totalEligibleRecordsProcessed],
    ['Excluded-Slot Records Omitted (Preserved in DB)', report.totalExcludedRecordsOmitted],
    [],
    ['EXCLUDED FULL DATES IN REPORTING MONTH'],
    ['Date', 'Exclusion Reason'],
    ...(report.excludedWholeDays.length > 0
      ? report.excludedWholeDays.map((d) => [d.date, d.reason])
      : [['None', 'No full-day closures or no-class dates excluded this month']]),
  ];
  const wsAudit = XLSX.utils.aoa_to_sheet(auditRows);
  wsAudit['!cols'] = [{ wch: 46 }, { wch: 42 }];
  XLSX.utils.book_append_sheet(wb, wsAudit, 'Schedule & Exclusions');

  XLSX.writeFile(wb, `LIRC_Seating_Statistics_By_User_${sanitizeFileSlug(report.monthLabel)}.xlsx`);
}
