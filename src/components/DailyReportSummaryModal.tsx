import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  Award,
  BarChart3,
  Building2,
  Calendar,
  Clock,
  PieChart as PieChartIcon,
  TrendingUp,
  Users,
  X,
} from 'lucide-react';
import { ComputedStatisticalReport, TimeSlotDefinition } from '../types/lirc';
import {
  CalendarActivity,
  TemporaryHourClosure,
} from '../utils/calendarActivities';
import { computeStatisticalReport, getLiteraryAreaColor } from '../utils/statistics';
import { gsapPopIn } from '../utils/animations';
import { PieSlice, SvgDonutPieChart } from './Charts';

interface DailyReportSummaryModalProps {
  isOpen: boolean;
  date: string | null;
  report: ComputedStatisticalReport | null;
  todayDate: string;
  currentSlot?: string | null;
  isOperatingHours?: boolean;
  calendarActivities?: CalendarActivity[];
  closedDaysOfWeek?: number[];
  hourClosures?: TemporaryHourClosure[];
  timeSlots?: TimeSlotDefinition[];
  onClose: () => void;
}

export const DailyReportSummaryModal: React.FC<DailyReportSummaryModalProps> = ({
  isOpen,
  date,
  report,
  todayDate,
  currentSlot,
  isOperatingHours,
  calendarActivities,
  closedDaysOfWeek,
  hourClosures,
  timeSlots,
  onClose,
}) => {
  const modalRef = useRef<HTMLDivElement | null>(null);
  const [hoveredSlotIdx, setHoveredSlotIdx] = useState<number | null>(null);

  useEffect(() => {
    if (isOpen && modalRef.current) {
      gsapPopIn(modalRef.current);
    }
  }, [isOpen, date]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    setHoveredSlotIdx(null);
  }, [date, isOpen]);

  const dailyReport = useMemo(() => {
    if (!report || !date) return null;
    const areas = report.areaSummaries.map((s) => s.area);
    const dayRecords = report.rawRecords.filter((r) => r.record_date === date);
    return computeStatisticalReport({
      reportType: 'daily',
      startDate: date,
      endDate: date,
      areas,
      records: dayRecords,
      todayDate,
      currentSlot: currentSlot || null,
      isOperatingHours: Boolean(isOperatingHours),
      calendarActivities,
      closedDaysOfWeek,
      hourClosures,
      timeSlots,
    });
  }, [
    report,
    date,
    todayDate,
    currentSlot,
    isOperatingHours,
    calendarActivities,
    closedDaysOfWeek,
    hourClosures,
    timeSlots,
  ]);

  const dayMetaRow = useMemo(() => {
    if (!report || !date) return null;
    return report.dailyBreakdown.find((d) => d.date === date) || null;
  }, [report, date]);

  const periodSlices: PieSlice[] = useMemo(() => {
    if (!dailyReport) return [];
    const groups = {
      Morning: 0,
      Midday: 0,
      Afternoon: 0,
      LateEvening: 0,
    };
    for (const slot of dailyReport.slotBreakdown) {
      const combined = slot.totalAcrossAreas + slot.totalFacultyAcrossAreas;
      if (slot.period === 'Morning') groups.Morning += combined;
      else if (slot.period === 'Midday') groups.Midday += combined;
      else if (slot.period === 'Afternoon') groups.Afternoon += combined;
      else groups.LateEvening += combined;
    }
    return [
      { id: 'morning', label: 'Morning', value: groups.Morning, color: '#71865A' },
      { id: 'midday', label: 'Midday', value: groups.Midday, color: '#E7B84B' },
      { id: 'afternoon', label: 'Afternoon', value: groups.Afternoon, color: '#A83232' },
      { id: 'late', label: 'Late Afternoon / Eve', value: groups.LateEvening, color: '#4A6FA5' },
    ];
  }, [dailyReport]);

  if (!isOpen || !dailyReport || !date) return null;

  const areaSlices: PieSlice[] = dailyReport.areaSummaries.map((s) => ({
    id: `area-${s.area.id}`,
    label: s.area.name,
    value: s.totalOccupancy,
    color: getLiteraryAreaColor(s.area.code, s.area.color_hex),
  }));

  const visitorMixSlices: PieSlice[] = [
    { id: 'students', label: 'Students', value: dailyReport.overallTotal, color: '#A83232' },
    { id: 'faculty', label: 'Faculty', value: dailyReport.totalFacultyCount, color: '#E7B84B' },
  ];

  const maxAreaCombined = Math.max(
    ...dailyReport.areaSummaries.map((s) => s.totalOccupancy + s.totalFacultyCount),
    1
  );
  const maxHourlyCombined = Math.max(
    ...dailyReport.hourlyBreakdown.map((h) => h.totalOccupancy + h.totalFacultyCount),
    1
  );
  const maxSlotCombined = Math.max(
    ...dailyReport.slotBreakdown.map((s) => s.totalAcrossAreas + s.totalFacultyAcrossAreas),
    1
  );

  // SVG line/area chart coordinates for 30-min intervals
  const svgWidth = 640;
  const svgHeight = 175;
  const padLeft = 28;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 28;
  const chartW = svgWidth - padLeft - padRight;
  const chartH = svgHeight - padTop - padBottom;

  const slotPoints = dailyReport.slotBreakdown.map((s, idx) => {
    const combined = s.totalAcrossAreas + s.totalFacultyAcrossAreas;
    const x =
      dailyReport.slotBreakdown.length <= 1
        ? padLeft + chartW / 2
        : padLeft + (idx / (dailyReport.slotBreakdown.length - 1)) * chartW;
    const y = padTop + chartH - (combined / maxSlotCombined) * chartH;
    return {
      ...s,
      combined,
      idx,
      x,
      y,
    };
  });

  const linePath = slotPoints
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');
  const areaPath =
    slotPoints.length > 0
      ? `${linePath} L ${slotPoints[slotPoints.length - 1].x.toFixed(1)} ${(padTop + chartH).toFixed(1)} L ${slotPoints[0].x.toFixed(1)} ${(padTop + chartH).toFixed(1)} Z`
      : '';

  const hoveredSlot =
    hoveredSlotIdx !== null && slotPoints[hoveredSlotIdx] ? slotPoints[hoveredSlotIdx] : null;

  return createPortal(
    <div
      className="fixed inset-0 z-[9999] w-screen h-screen bg-[#14100D]/80 dark:bg-black/90 backdrop-blur-[4px] flex items-center justify-center p-2 sm:p-4 animate-literary-fade"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={modalRef}
        className="literary-card bg-[#FFFFFF] dark:bg-[#1C1814] border border-[#E6D7C3] dark:border-[#383028] shadow-2xl w-full max-w-6xl max-h-[93vh] flex flex-col relative overflow-hidden rounded-3xl"
      >
        {/* Top Accent Bar */}
        <div className="h-1.5 w-full bg-gradient-to-r from-[#A83232] via-[#E7B84B] to-[#71865A] shrink-0" />

        {/* Modal Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-[#E6D7C3] dark:border-[#383028] bg-[#FAF5EE]/90 dark:bg-[#221D18] shrink-0">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-11 h-11 rounded-2xl bg-[#A83232] flex items-center justify-center text-white shadow-sm shrink-0">
                <Calendar className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-base sm:text-lg font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] truncate">
                    {dailyReport.periodLabel} — Daily Visual Summary
                  </h2>
                  <span
                    className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full border ${
                      dailyReport.missingSlotsCount > 0
                        ? 'bg-[#FEF9EC] dark:bg-[#2C2210] text-[#9A6304] dark:text-[#F5D075] border-[#E7B84B]/50'
                        : 'bg-[#F1F5EE] dark:bg-[#1E2A19] text-[#455436] dark:text-[#A7C48B] border-[#71865A]/40'
                    }`}
                  >
                    {dailyReport.completionRate}% Complete
                  </span>
                </div>
                <p className="text-xs text-[#6E665E] dark:text-[#A6998C] mt-0.5 flex items-center gap-1.5 flex-wrap">
                  <span>{dailyReport.totalSlotEntries} / {dailyReport.expectedTotalSlots} area slots recorded</span>
                  {dayMetaRow && dayMetaRow.missingSlots > 0 && (
                    <>
                      <span>•</span>
                      <span className="text-[#9A6304] dark:text-[#F5D075] font-medium">
                        {dayMetaRow.missingSlots} pending/missing slot(s)
                      </span>
                    </>
                  )}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close daily visual summary"
              className="p-2 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-white dark:bg-[#181411] text-[#6E665E] hover:text-[#A83232] hover:border-[#A83232]/40 transition cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6">
          {/* KPI Summary Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="p-4 rounded-2xl bg-[#FDF8F6] dark:bg-[#241B19] border border-[#E6D7C3] dark:border-[#383028] relative overflow-hidden">
              <div className="h-1 w-full bg-[#A83232] absolute top-0 left-0" />
              <div className="flex items-center justify-between text-[11px] font-medium text-[#6E665E] dark:text-[#A6998C]">
                <span>Combined Attendance</span>
                <Users className="w-3.5 h-3.5 text-[#A83232]" />
              </div>
              <div className="text-xl sm:text-2xl font-stat font-bold text-[#332F2B] dark:text-[#F0E8DE] mt-1">
                {dailyReport.combinedOverallTotal.toLocaleString()}
              </div>
              <div className="text-[11px] font-stat text-[#6E665E] dark:text-[#A6998C] mt-0.5">
                <span className="text-[#A83232] font-semibold">
                  {dailyReport.overallTotal.toLocaleString()}
                </span>{' '}
                students •{' '}
                <span className="text-[#9A6304] dark:text-[#F5D075] font-semibold">
                  {dailyReport.totalFacultyCount.toLocaleString()}
                </span>{' '}
                faculty
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-[#FAF5EE]/70 dark:bg-[#241F1A] border border-[#E6D7C3] dark:border-[#383028] relative overflow-hidden">
              <div className="h-1 w-full bg-[#71865A] absolute top-0 left-0" />
              <div className="flex items-center justify-between text-[11px] font-medium text-[#6E665E] dark:text-[#A6998C]">
                <span>Top Area</span>
                <Building2 className="w-3.5 h-3.5 text-[#71865A]" />
              </div>
              <div className="text-base sm:text-lg font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] mt-1.5 truncate">
                {dailyReport.peakArea?.areaName || '—'}
              </div>
              <div className="text-[11px] font-stat text-[#6E665E] dark:text-[#A6998C] mt-0.5">
                {dailyReport.peakArea
                  ? `${dailyReport.peakArea.total.toLocaleString()} students (${dailyReport.peakArea.sharePercent}%)`
                  : 'No occupancy recorded yet'}
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-[#FFFBF2] dark:bg-[#231B0E] border border-[#E6D7C3] dark:border-[#383028] relative overflow-hidden">
              <div className="h-1 w-full bg-[#E7B84B] absolute top-0 left-0" />
              <div className="flex items-center justify-between text-[11px] font-medium text-[#6E665E] dark:text-[#A6998C]">
                <span>Peak Hour</span>
                <Award className="w-3.5 h-3.5 text-[#9A6304]" />
              </div>
              <div className="text-base sm:text-lg font-heading font-bold text-[#9A6304] dark:text-[#F5D075] mt-1.5 truncate">
                {dailyReport.peakHour?.label || '—'}
              </div>
              <div className="text-[11px] font-stat text-[#6E665E] dark:text-[#A6998C] mt-0.5">
                {dailyReport.peakHour
                  ? `${dailyReport.peakHour.total.toLocaleString()} students during peak`
                  : 'No peak hour recorded'}
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-[#FAF5EE]/70 dark:bg-[#241F1A] border border-[#E6D7C3] dark:border-[#383028] relative overflow-hidden">
              <div className="h-1 w-full bg-[#332F2B] dark:bg-[#A6998C] absolute top-0 left-0" />
              <div className="flex items-center justify-between text-[11px] font-medium text-[#6E665E] dark:text-[#A6998C]">
                <span>Interval Logging</span>
                <Activity className="w-3.5 h-3.5 text-[#332F2B] dark:text-[#F0E8DE]" />
              </div>
              <div className="text-xl sm:text-2xl font-stat font-bold text-[#332F2B] dark:text-[#F0E8DE] mt-1">
                {dailyReport.completionRate}%
              </div>
              <div className="text-[11px] font-stat text-[#6E665E] dark:text-[#A6998C] mt-0.5">
                {dailyReport.totalSlotEntries} / {dailyReport.expectedTotalSlots} slots recorded
              </div>
            </div>
          </div>

          {/* PIE CHARTS SECTION */}
          <div>
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] flex items-center gap-2">
                <PieChartIcon className="w-4 h-4 text-[#A83232]" />
                <span>Pie Chart Breakdowns</span>
              </h3>
              <span className="text-[11px] text-[#6E665E] dark:text-[#A6998C]">
                Hover any slice or legend item for exact share
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <SvgDonutPieChart
                title="Occupancy by Library Area"
                subtitle="Student distribution across zones"
                slices={areaSlices}
                centerPrimary={dailyReport.overallTotal.toLocaleString()}
                centerSecondary="Students"
              />

              <SvgDonutPieChart
                title="Visitor Composition"
                subtitle="Students vs. Faculty on this day"
                slices={visitorMixSlices}
                centerPrimary={dailyReport.combinedOverallTotal.toLocaleString()}
                centerSecondary="Combined"
              />

              <SvgDonutPieChart
                title="Time-of-Day Distribution"
                subtitle="Combined visitors by shift window"
                slices={periodSlices}
                centerPrimary={dailyReport.combinedOverallTotal.toLocaleString()}
                centerSecondary="By Period"
              />
            </div>
          </div>

          {/* BAR & TREND GRAPHS SECTION */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Occupancy by Area Horizontal Bar Graph */}
            <div className="lg:col-span-5 p-5 rounded-2xl bg-[#FAF5EE]/70 dark:bg-[#241F1A] border border-[#E6D7C3] dark:border-[#383028] flex flex-col justify-between">
              <div>
                <div className="flex items-start justify-between gap-2 mb-4 pb-3 border-b border-[#E6D7C3] dark:border-[#383028]">
                  <div>
                    <h4 className="text-sm font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] flex items-center gap-1.5">
                      <Building2 className="w-4 h-4 text-[#A83232]" />
                      <span>Area Comparison Graph</span>
                    </h4>
                    <p className="text-[11px] text-[#6E665E] dark:text-[#A6998C] mt-0.5">
                      Students & Faculty across each zone
                    </p>
                  </div>
                </div>

                <div className="space-y-3.5">
                  {dailyReport.areaSummaries.map((item) => {
                    const combined = item.totalOccupancy + item.totalFacultyCount;
                    const widthPct =
                      combined > 0 ? Math.max(5, Math.round((combined / maxAreaCombined) * 100)) : 0;
                    const color = getLiteraryAreaColor(item.area.code, item.area.color_hex);
                    return (
                      <div key={item.area.id}>
                        <div className="flex items-center justify-between text-xs mb-1">
                          <span className="font-semibold text-[#332F2B] dark:text-[#F0E8DE] flex items-center gap-2 truncate">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: color }}
                            />
                            <span className="truncate">{item.area.name}</span>
                          </span>
                          <span className="font-stat font-bold text-[#332F2B] dark:text-[#F0E8DE] shrink-0">
                            {item.totalOccupancy.toLocaleString()}
                            {item.totalFacultyCount > 0 && (
                              <span className="ml-1 text-[10px] font-semibold text-[#9A6304] dark:text-[#F5D075]">
                                +{item.totalFacultyCount}f
                              </span>
                            )}{' '}
                            <span className="text-[#6E665E] dark:text-[#A6998C] font-normal">
                              ({item.sharePercent}%)
                            </span>
                          </span>
                        </div>
                        <div className="w-full h-2.5 rounded-full bg-[#E6D7C3]/70 dark:bg-[#383028] overflow-hidden">
                          <div
                            className="h-full rounded-full transition-all duration-500"
                            style={{ width: `${widthPct}%`, backgroundColor: color }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Hourly Occupancy Bar Graph */}
            <div className="lg:col-span-7 p-5 rounded-2xl bg-[#FAF5EE]/70 dark:bg-[#241F1A] border border-[#E6D7C3] dark:border-[#383028] flex flex-col justify-between">
              <div>
                <div className="flex flex-wrap items-start justify-between gap-2 mb-4 pb-3 border-b border-[#E6D7C3] dark:border-[#383028]">
                  <div>
                    <h4 className="text-sm font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] flex items-center gap-1.5">
                      <BarChart3 className="w-4 h-4 text-[#A83232]" />
                      <span>Hourly Occupancy Graph</span>
                    </h4>
                    <p className="text-[11px] text-[#6E665E] dark:text-[#A6998C] mt-0.5">
                      Combined hourly volume on {dailyReport.periodLabel}
                    </p>
                  </div>
                  {dailyReport.peakHour && (
                    <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-[#F1F5EE] dark:bg-[#1E2A19] text-[#455436] dark:text-[#A7C48B] border border-[#71865A]/40">
                      Peak: {dailyReport.peakHour.label}
                    </span>
                  )}
                </div>

                <div className="h-44 flex items-end gap-2 pt-4 pb-2 border-b border-[#E6D7C3] dark:border-[#383028] overflow-x-auto">
                  {dailyReport.hourlyBreakdown.map((h) => {
                    const combined = h.totalOccupancy + h.totalFacultyCount;
                    const heightPct =
                      combined > 0
                        ? Math.max(8, Math.round((combined / maxHourlyCombined) * 100))
                        : 2;
                    const studentSharePct =
                      combined > 0 ? Math.round((h.totalOccupancy / combined) * 100) : 100;
                    const isPeak = dailyReport.peakHour?.label === h.label && combined > 0;
                    return (
                      <div
                        key={h.hourKey}
                        className="flex-1 min-w-[36px] h-full flex flex-col justify-end items-center group"
                        title={`${h.label}: ${h.totalOccupancy.toLocaleString()} students, ${h.totalFacultyCount.toLocaleString()} faculty`}
                      >
                        <span className="text-[10px] font-stat font-bold text-[#332F2B] dark:text-[#F0E8DE] mb-1">
                          {combined.toLocaleString()}
                        </span>
                        <div
                          className="w-full max-w-[32px] rounded-t-md overflow-hidden flex flex-col justify-end transition-all duration-300"
                          style={{ height: `${heightPct}%` }}
                        >
                          {combined === 0 ? (
                            <div className="w-full h-full bg-[#E6D7C3] dark:bg-[#383028]" />
                          ) : (
                            <>
                              {h.totalFacultyCount > 0 && (
                                <div
                                  className="w-full bg-[#E7B84B]"
                                  style={{ height: `${100 - studentSharePct}%` }}
                                />
                              )}
                              <div
                                className="w-full transition-colors"
                                style={{
                                  height: `${studentSharePct}%`,
                                  backgroundColor: isPeak ? '#71865A' : '#A83232',
                                }}
                              />
                            </>
                          )}
                        </div>
                        <span className="text-[10px] font-medium text-[#6E665E] dark:text-[#A6998C] mt-1.5 whitespace-nowrap">
                          {h.shortLabel}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#6E665E] dark:text-[#A6998C] pt-3">
                <div className="flex items-center gap-3">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-[#A83232]" />
                    Students
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-[#E7B84B]" />
                    Faculty
                  </span>
                </div>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-sm bg-[#71865A]" />
                  Peak Hour
                </span>
              </div>
            </div>
          </div>

          {/* 30-Minute Interval Trend Curve */}
          <div className="p-5 rounded-2xl bg-[#FAF5EE]/70 dark:bg-[#241F1A] border border-[#E6D7C3] dark:border-[#383028]">
            <div className="flex flex-wrap items-start justify-between gap-2 mb-3 pb-3 border-b border-[#E6D7C3] dark:border-[#383028]">
              <div>
                <h4 className="text-sm font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] flex items-center gap-1.5">
                  <TrendingUp className="w-4 h-4 text-[#A83232]" />
                  <span>30-Minute Interval Trend — {dailyReport.periodLabel}</span>
                </h4>
                <p className="text-[11px] text-[#6E665E] dark:text-[#A6998C] mt-0.5">
                  {hoveredSlot
                    ? `${hoveredSlot.label}: ${hoveredSlot.totalAcrossAreas.toLocaleString()} students, ${hoveredSlot.totalFacultyAcrossAreas.toLocaleString()} faculty${hoveredSlot.isExcluded ? ` (Excluded: ${hoveredSlot.exclusionReason || 'Closed'})` : ''}`
                    : 'Hover any interval point to inspect occupancy across all 6 areas'}
                </p>
              </div>
              <span className="text-[11px] font-stat font-semibold px-2.5 py-1 rounded-full bg-white dark:bg-[#181411] border border-[#E6D7C3] dark:border-[#383028] text-[#6E665E] dark:text-[#A6998C]">
                {dailyReport.slotBreakdown.length} slots
              </span>
            </div>

            {slotPoints.length === 0 ? (
              <div className="h-44 flex items-center justify-center text-xs text-[#6E665E]">
                No 30-minute interval definitions available.
              </div>
            ) : (
              <div className="w-full overflow-x-auto">
                <svg viewBox={`0 0 ${svgWidth} ${svgHeight}`} className="w-full min-w-[460px] h-44">
                  <defs>
                    <linearGradient id={`dailyGrad-${date}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#A83232" stopOpacity="0.32" />
                      <stop offset="100%" stopColor="#A83232" stopOpacity="0.02" />
                    </linearGradient>
                  </defs>

                  {[0, 0.5, 1].map((frac) => {
                    const gy = padTop + chartH * (1 - frac);
                    const labelVal = Math.round(maxSlotCombined * frac);
                    return (
                      <g key={frac}>
                        <line
                          x1={padLeft}
                          y1={gy}
                          x2={svgWidth - padRight}
                          y2={gy}
                          stroke="currentColor"
                          strokeDasharray={frac === 0 ? undefined : '3 3'}
                          className="text-[#E6D7C3] dark:text-[#383028]"
                        />
                        <text
                          x={padLeft - 6}
                          y={gy + 3}
                          textAnchor="end"
                          className="fill-[#8C7F72] dark:fill-[#A6998C] text-[9px] font-stat"
                        >
                          {dailyReport.combinedOverallTotal === 0 && frac > 0 ? '' : labelVal}
                        </text>
                      </g>
                    );
                  })}

                  {areaPath && <path d={areaPath} fill={`url(#dailyGrad-${date})`} />}

                  {linePath && (
                    <path
                      d={linePath}
                      fill="none"
                      stroke="#A83232"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}

                  {slotPoints.map((pt) => {
                    const isHovered = hoveredSlotIdx === pt.idx;
                    const showXLabel = pt.idx % 3 === 0 || pt.idx === slotPoints.length - 1;
                    return (
                      <g
                        key={pt.slot}
                        className="cursor-pointer"
                        onMouseEnter={() => setHoveredSlotIdx(pt.idx)}
                        onMouseLeave={() => setHoveredSlotIdx(null)}
                      >
                        {isHovered && (
                          <line
                            x1={pt.x}
                            y1={padTop}
                            x2={pt.x}
                            y2={padTop + chartH}
                            stroke="#A83232"
                            strokeOpacity="0.35"
                            strokeDasharray="3 3"
                          />
                        )}
                        <circle
                          cx={pt.x}
                          cy={pt.y}
                          r={isHovered ? 5.5 : pt.combined > 0 ? 3.5 : 2.5}
                          fill={pt.isExcluded ? '#E7B84B' : '#A83232'}
                          stroke="#FFFFFF"
                          strokeWidth="1.5"
                        />
                        {showXLabel && (
                          <text
                            x={pt.x}
                            y={svgHeight - 8}
                            textAnchor="middle"
                            className="fill-[#6E665E] dark:fill-[#A6998C] text-[9px] font-stat"
                          >
                            {pt.slot}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#6E665E] dark:text-[#A6998C] pt-2">
              <div className="flex items-center gap-4">
                <span className="inline-flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-[#A83232]" />
                  <span>Full operating day 30-min trajectory</span>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-[#E7B84B]" />
                  <span>Calendar / Hour Closure Excluded</span>
                </span>
              </div>
              {dailyReport.combinedOverallTotal === 0 && (
                <span className="italic">No occupancy entries recorded for this date yet</span>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
