import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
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
  SeatingStatisticsReportData,
} from './seatingStatisticsReport';

function sanitizeFileSlug(label: string): string {
  return label
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
}

async function loadLogoAssets(): Promise<{ dataUrl: string; bytes: Uint8Array } | null> {
  try {
    const res = await fetch('/logo.png');
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    const dataUrl = `data:image/png;base64,${btoa(binary)}`;
    return { dataUrl, bytes };
  } catch {
    return null;
  }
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
  const logo = await loadLogoAssets();

  // Top decorative institutional accent bar
  doc.setFillColor(168, 50, 50); // Burgundy #A83232
  doc.rect(0, 0, pageWidth, 8, 'F');
  doc.setFillColor(231, 184, 75); // Academic Gold #E7B84B
  doc.rect(0, 8, pageWidth, 2.5, 'F');

  // Institutional Header
  let y = 26;
  if (logo) {
    try {
      doc.addImage(logo.dataUrl, 'PNG', margin, y + 2, 54, 36);
    } catch {
      // ignore logo error
    }
  }

  doc.setTextColor(168, 50, 50);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13.5);
  doc.text(report.institutionName.toUpperCase(), pageWidth / 2, y + 12, { align: 'center' });

  doc.setTextColor(51, 47, 43);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text(report.departmentName.toUpperCase(), pageWidth / 2, y + 26, { align: 'center' });

  doc.setFontSize(11.5);
  doc.setTextColor(30, 27, 24);
  doc.text(report.reportTitle, pageWidth / 2, y + 43, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(92, 84, 78);
  doc.text(
    `${report.semester}, SY: ${report.schoolYear}   |   Reporting Period: ${report.monthLabel}`,
    pageWidth / 2,
    y + 57,
    { align: 'center' }
  );

  y += 68;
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

  // Consolidated Summary Table
  if (y + 120 > pageHeight - 95) {
    doc.addPage();
    y = 40;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(51, 47, 43);
  doc.text('CONSOLIDATED SECTION SUMMARY', margin, y);

  autoTable(doc, {
    startY: y + 6,
    margin: { left: margin, right: margin },
    head: [
      [
        'Library Section',
        'Total Users',
        'Avg. Users / Day',
        'Avg. Users / Hour',
        '% of Students / Day',
      ],
    ],
    body: [
      ...report.sections.map((s) => [
        s.subtitle ? `${s.proseName} (Circulation & Periodicals)` : s.proseName,
        s.totalUsers.toLocaleString(),
        formatStatDecimal(s.averageUsersPerDay),
        formatStatDecimal(s.averageUsersPerHour),
        `${formatStatDecimal(s.studentUsagePercentage)}%`,
      ]),
      [
        'OVERALL TOTAL (ALL 5 SECTIONS)',
        report.grandTotalUsers.toLocaleString(),
        formatStatDecimal(report.grandAverageUsersPerDay),
        formatStatDecimal(report.grandAverageUsersPerHour),
        `${formatStatDecimal(report.grandStudentUsagePercentage)}%`,
      ],
    ],
    theme: 'grid',
    headStyles: {
      fillColor: [168, 50, 50],
      textColor: 255,
      fontSize: 8.5,
      fontStyle: 'bold',
    },
    bodyStyles: {
      fontSize: 8.5,
      textColor: [51, 47, 43],
    },
    columnStyles: {
      1: { halign: 'right' },
      2: { halign: 'right' },
      3: { halign: 'right' },
      4: { halign: 'right' },
    },
    didParseCell: (data) => {
      if (data.section === 'body' && data.row.index === report.sections.length) {
        data.cell.styles.fillColor = [245, 235, 221];
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.textColor = [51, 47, 43];
      }
    },
  });

  // Prepared By & Noted By Signatories
  const afterTableY =
    (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 26;
  const sigY = afterTableY > pageHeight - 90 ? (doc.addPage(), 52) : afterTableY;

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

  // Subtle footer timestamp
  doc.setFontSize(7.5);
  doc.setTextColor(140, 130, 122);
  doc.text(
    `Generated via LIRC STAT on ${report.generatedAt}  |  Baggage excluded; Calendar & Advanced Settings exclusions applied.`,
    pageWidth / 2,
    pageHeight - 20,
    { align: 'center' }
  );

  doc.save(`LIRC_Seating_Statistics_${sanitizeFileSlug(report.monthLabel)}.pdf`);
}

/**
 * 2. OFFICIAL WORD (.docx) EXPORT
 * Editable Microsoft Word document preserving official structure, formulas, and signatories.
 */
export async function exportSeatingStatisticsToWord(
  report: SeatingStatisticsReportData
): Promise<void> {
  const logo = await loadLogoAssets();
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

  if (logo) {
    children.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { after: 80 },
        children: [
          new ImageRun({
            type: 'png',
            data: logo.bytes,
            transformation: { width: 72, height: 48 },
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
          text: report.institutionName.toUpperCase(),
          bold: true,
          size: 28,
          color: 'A83232',
          font: 'Calibri',
        }),
      ],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 30 },
      children: [
        new TextRun({
          text: report.departmentName.toUpperCase(),
          bold: true,
          size: 21,
          color: '332F2B',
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

  // Consolidated Summary Table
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
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: [
        new TableRow({
          tableHeader: true,
          children: [
            makeCell('Library Section', { header: true }),
            makeCell('Total Users', { header: true, right: true }),
            makeCell('Avg. Users / Day', { header: true, right: true }),
            makeCell('Avg. Users / Hour', { header: true, right: true }),
            makeCell('% of Students / Day', { header: true, right: true }),
          ],
        }),
        ...report.sections.map(
          (s) =>
            new TableRow({
              children: [
                makeCell(s.subtitle ? `${s.proseName} (Circulation & Periodicals)` : s.proseName),
                makeCell(s.totalUsers.toLocaleString(), { right: true }),
                makeCell(formatStatDecimal(s.averageUsersPerDay), { right: true }),
                makeCell(formatStatDecimal(s.averageUsersPerHour), { right: true }),
                makeCell(`${formatStatDecimal(s.studentUsagePercentage)}%`, { right: true }),
              ],
            })
        ),
        new TableRow({
          children: [
            makeCell('OVERALL TOTAL (ALL 5 SECTIONS)', { bold: true, shaded: 'F5EBDD' }),
            makeCell(report.grandTotalUsers.toLocaleString(), {
              right: true,
              bold: true,
              shaded: 'F5EBDD',
            }),
            makeCell(formatStatDecimal(report.grandAverageUsersPerDay), {
              right: true,
              bold: true,
              shaded: 'F5EBDD',
            }),
            makeCell(formatStatDecimal(report.grandAverageUsersPerHour), {
              right: true,
              bold: true,
              shaded: 'F5EBDD',
            }),
            makeCell(`${formatStatDecimal(report.grandStudentUsagePercentage)}%`, {
              right: true,
              bold: true,
              shaded: 'F5EBDD',
            }),
          ],
        }),
      ],
    })
  );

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
          page: { margin: { top: 720, right: 720, bottom: 720, left: 720 } },
        },
        children,
      },
    ],
  });

  const blob = await Packer.toBlob(doc);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `LIRC_Seating_Statistics_${sanitizeFileSlug(report.monthLabel)}.docx`;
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

  // General Population Information (Rows 6..10 -> Excel rows 7..11)
  // B8 (r=7,c=1) = Student Pop (live sum of the 5 sections in this month: B15:B19)
  // B9 (r=8,c=1) = Faculty Pop (overall faculty observed in this month)
  // B10 (r=9,c=1) = Total School Days
  // B11 (r=10,c=1) = Library Hours per Day
  const firstSecRow = 14; // 0-indexed -> Excel row 15
  const firstExcelRow = firstSecRow + 1;
  const lastExcelRow = firstSecRow + report.sections.length;

  setCell(6, 0, 'GENERAL POPULATION & SCHEDULE SUMMARY (AUTOMATICALLY COMPUTED)');
  setCell(7, 0, 'Total Student Population (Month Summary)');
  setCell(7, 1, report.totalStudentPopulation, {
    f: `SUM(B${firstExcelRow}:B${lastExcelRow})`,
    z: '#,##0',
  });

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

  setCell(totalRow, 0, 'OVERALL TOTAL (ALL 5 SECTIONS)');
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

  XLSX.writeFile(wb, `LIRC_Seating_Statistics_${sanitizeFileSlug(report.monthLabel)}.xlsx`);
}
