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
import { ComputedStatisticalReport } from '../types/lirc';
import { getLiteraryAreaColor } from '../utils/statistics';
import { gsapPopIn } from '../utils/animations';

interface AreaReportSummaryModalProps {
  isOpen: boolean;
  areaId: number | null;
  report: ComputedStatisticalReport | null;
  onSelectArea: (areaId: number) => void;
  onClose: () => void;
}

interface PieSlice {
  id: string;
  label: string;
  value: number;
  color: string;
  highlight?: boolean;
  sublabel?: string;
}

const SvgDonutPieChart: React.FC<{
  title: string;
  subtitle: string;
  slices: PieSlice[];
  centerPrimary: string;
  centerSecondary: string;
  emptyLabel?: string;
}> = ({ title, subtitle, slices, centerPrimary, centerSecondary, emptyLabel = 'No recorded data' }) => {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const total = useMemo(
    () => slices.reduce((sum, s) => sum + Math.max(0, s.value), 0),
    [slices]
  );

  const radius = 42;
  const circumference = 2 * Math.PI * radius;

  const computedArcs = useMemo(() => {
    if (total <= 0) return [];
    let runningOffset = 0;
    return slices
      .filter((s) => s.value > 0)
      .map((s) => {
        const fraction = s.value / total;
        const length = fraction * circumference;
        const offset = runningOffset;
        runningOffset += length;
        return {
          ...s,
          fraction,
          percent: Math.round(fraction * 1000) / 10,
          length,
          offset,
        };
      });
  }, [slices, total, circumference]);

  const activeSlice = useMemo(
    () => computedArcs.find((a) => a.id === hoveredId) || null,
    [computedArcs, hoveredId]
  );

  return (
    <div className="p-4 rounded-2xl bg-[#FAF5EE]/80 dark:bg-[#241F1A] border border-[#E6D7C3] dark:border-[#383028] flex flex-col justify-between gap-3">
      <div>
        <h4 className="text-xs font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] flex items-center gap-1.5">
          <PieChartIcon className="w-3.5 h-3.5 text-[#A83232]" />
          <span>{title}</span>
        </h4>
        <p className="text-[11px] text-[#6E665E] dark:text-[#A6998C] mt-0.5">{subtitle}</p>
      </div>

      <div className="flex flex-col sm:flex-row lg:flex-col xl:flex-row items-center gap-4">
        {/* SVG Donut / Pie */}
        <div className="relative w-32 h-32 shrink-0 flex items-center justify-center">
          <svg viewBox="0 0 120 120" className="w-full h-full -rotate-90 overflow-visible">
            <circle
              cx="60"
              cy="60"
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeWidth="18"
              className="text-[#E6D7C3]/55 dark:text-[#383028]"
            />
            {computedArcs.map((arc) => {
              const isHovered = hoveredId === arc.id;
              const isDimmed = hoveredId !== null && !isHovered;
              return (
                <circle
                  key={arc.id}
                  cx="60"
                  cy="60"
                  r={radius}
                  fill="none"
                  stroke={arc.color}
                  strokeWidth={isHovered || arc.highlight ? 21 : 18}
                  strokeDasharray={`${arc.length} ${circumference}`}
                  strokeDashoffset={-arc.offset}
                  className="transition-all duration-200 cursor-pointer"
                  style={{ opacity: isDimmed ? 0.45 : 1 }}
                  onMouseEnter={() => setHoveredId(arc.id)}
                  onMouseLeave={() => setHoveredId(null)}
                />
              );
            })}
          </svg>
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none px-3">
            {total <= 0 ? (
              <>
                <span className="text-sm font-stat font-bold text-[#8C7F72] dark:text-[#A6998C]">0</span>
                <span className="text-[9px] text-[#8C7F72] dark:text-[#A6998C] leading-tight">
                  {emptyLabel}
                </span>
              </>
            ) : activeSlice ? (
              <>
                <span className="text-sm font-stat font-bold text-[#332F2B] dark:text-[#F0E8DE] leading-none">
                  {activeSlice.percent}%
                </span>
                <span className="text-[10px] font-semibold text-[#6E665E] dark:text-[#A6998C] truncate max-w-[74px] mt-0.5">
                  {activeSlice.value.toLocaleString()}
                </span>
              </>
            ) : (
              <>
                <span className="text-sm font-stat font-bold text-[#332F2B] dark:text-[#F0E8DE] leading-none">
                  {centerPrimary}
                </span>
                <span className="text-[9px] font-medium text-[#6E665E] dark:text-[#A6998C] mt-0.5 leading-tight max-w-[72px]">
                  {centerSecondary}
                </span>
              </>
            )}
          </div>
        </div>

        {/* Legend */}
        <div className="flex-1 w-full space-y-1.5 min-w-0">
          {slices.map((s) => {
            const pct = total > 0 ? Math.round((s.value / total) * 1000) / 10 : 0;
            const isActive = hoveredId === s.id || s.highlight;
            return (
              <div
                key={s.id}
                onMouseEnter={() => setHoveredId(s.id)}
                onMouseLeave={() => setHoveredId(null)}
                className={`flex items-center justify-between gap-2 px-2 py-1 rounded-lg text-[11px] transition-colors cursor-default ${
                  isActive
                    ? 'bg-white dark:bg-[#1C1814] shadow-2xs border border-[#E6D7C3] dark:border-[#383028]'
                    : 'hover:bg-white/60 dark:hover:bg-[#1C1814]/60'
                }`}
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: s.color }}
                  />
                  <span className="truncate font-medium text-[#332F2B] dark:text-[#F0E8DE]">
                    {s.label}
                  </span>
                </span>
                <span className="font-stat font-bold text-[#332F2B] dark:text-[#F0E8DE] shrink-0">
                  {s.value.toLocaleString()}{' '}
                  <span className="text-[#6E665E] dark:text-[#A6998C] font-normal">({pct}%)</span>
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

export const AreaReportSummaryModal: React.FC<AreaReportSummaryModalProps> = ({
  isOpen,
  areaId,
  report,
  onSelectArea,
  onClose,
}) => {
  const modalRef = useRef<HTMLDivElement | null>(null);
  const [hoveredSlotIdx, setHoveredSlotIdx] = useState<number | null>(null);

  useEffect(() => {
    if (isOpen && modalRef.current) {
      gsapPopIn(modalRef.current);
    }
  }, [isOpen, areaId]);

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
  }, [areaId, isOpen]);

  const areaSummary = useMemo(() => {
    if (!report || areaId === null) return null;
    return report.areaSummaries.find((s) => s.area.id === areaId) || null;
  }, [report, areaId]);

  const areaRank = useMemo(() => {
    if (!report || !areaSummary) return 1;
    const ranked = [...report.areaSummaries].sort((a, b) => {
      const combDiff =
        b.totalOccupancy + b.totalFacultyCount - (a.totalOccupancy + a.totalFacultyCount);
      if (combDiff !== 0) return combDiff;
      return a.area.display_order - b.area.display_order;
    });
    const idx = ranked.findIndex((s) => s.area.id === areaSummary.area.id);
    return idx >= 0 ? idx + 1 : 1;
  }, [report, areaSummary]);

  const areaHourlyRows = useMemo(() => {
    if (!report || areaId === null) return [];
    return report.hourlyBreakdown.map((h) => {
      const students = h.areaTotals[areaId] || 0;
      const faculty = h.areaFacultyTotals[areaId] || 0;
      const avg = h.areaAverages[areaId] || 0;
      return {
        hourKey: h.hourKey,
        label: h.label,
        shortLabel: h.shortLabel,
        students,
        faculty,
        combined: students + faculty,
        average: avg,
      };
    });
  }, [report, areaId]);

  const peakAreaHour = useMemo(() => {
    let best: (typeof areaHourlyRows)[number] | null = null;
    for (const row of areaHourlyRows) {
      if (row.combined > 0 && (!best || row.combined > best.combined)) {
        best = row;
      }
    }
    return best;
  }, [areaHourlyRows]);

  const areaSlotRows = useMemo(() => {
    if (!report || areaId === null) return [];
    return report.slotBreakdown.map((s) => {
      const students = s.areaTotals[areaId] || 0;
      const faculty = s.areaFacultyTotals[areaId] || 0;
      return {
        slot: s.slot,
        label: s.label,
        period: s.period,
        students,
        faculty,
        combined: students + faculty,
        average: s.areaAverages[areaId] || 0,
        isExcluded: Boolean(s.isExcluded),
        exclusionReason: s.exclusionReason,
      };
    });
  }, [report, areaId]);

  const areaDailyRows = useMemo(() => {
    if (!report || areaId === null) return [];
    return report.dailyBreakdown.map((d) => {
      const students = d.areaTotals[areaId] || 0;
      const faculty = d.areaFacultyTotals[areaId] || 0;
      return {
        date: d.date,
        formattedDate: d.formattedDate,
        dayOfWeek: d.dayOfWeek,
        students,
        faculty,
        combined: students + faculty,
        missingSlots: d.missingSlots,
      };
    });
  }, [report, areaId]);

  const periodSlices: PieSlice[] = useMemo(() => {
    const groups = {
      Morning: 0,
      Midday: 0,
      Afternoon: 0,
      LateEvening: 0,
    };
    for (const slot of areaSlotRows) {
      if (slot.period === 'Morning') groups.Morning += slot.combined;
      else if (slot.period === 'Midday') groups.Midday += slot.combined;
      else if (slot.period === 'Afternoon') groups.Afternoon += slot.combined;
      else groups.LateEvening += slot.combined;
    }
    return [
      { id: 'morning', label: 'Morning', value: groups.Morning, color: '#71865A' },
      { id: 'midday', label: 'Midday', value: groups.Midday, color: '#E7B84B' },
      { id: 'afternoon', label: 'Afternoon', value: groups.Afternoon, color: '#A83232' },
      { id: 'late', label: 'Late Afternoon / Eve', value: groups.LateEvening, color: '#4A6FA5' },
    ];
  }, [areaSlotRows]);

  if (!isOpen || !report || !areaSummary) return null;

  const areaColor = getLiteraryAreaColor(areaSummary.area.code, areaSummary.area.color_hex);
  const combinedTotal = areaSummary.totalOccupancy + areaSummary.totalFacultyCount;

  const visitorMixSlices: PieSlice[] = [
    { id: 'students', label: 'Students', value: areaSummary.totalOccupancy, color: '#A83232' },
    { id: 'faculty', label: 'Faculty', value: areaSummary.totalFacultyCount, color: '#E7B84B' },
  ];

  const lircShareSlices: PieSlice[] = report.areaSummaries.map((s) => ({
    id: `area-${s.area.id}`,
    label: s.area.name,
    value: s.totalOccupancy,
    color: getLiteraryAreaColor(s.area.code, s.area.color_hex),
    highlight: s.area.id === areaSummary.area.id,
  }));

  const maxHourlyCombined = Math.max(...areaHourlyRows.map((h) => h.combined), 1);
  const maxSlotCombined = Math.max(...areaSlotRows.map((s) => s.combined), 1);
  const maxDailyCombined = Math.max(...areaDailyRows.map((d) => d.combined), 1);

  // SVG line/area chart coordinates for 30-min intervals
  const svgWidth = 640;
  const svgHeight = 175;
  const padLeft = 28;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 28;
  const chartW = svgWidth - padLeft - padRight;
  const chartH = svgHeight - padTop - padBottom;

  const slotPoints = areaSlotRows.map((s, idx) => {
    const x =
      areaSlotRows.length <= 1
        ? padLeft + chartW / 2
        : padLeft + (idx / (areaSlotRows.length - 1)) * chartW;
    const y = padTop + chartH - (s.combined / maxSlotCombined) * chartH;
    return { ...s, idx, x, y };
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
        {/* Area Color Accent Bar */}
        <div
          className="h-1.5 w-full shrink-0"
          style={{ backgroundColor: areaColor }}
        />

        {/* Modal Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-[#E6D7C3] dark:border-[#383028] bg-[#FAF5EE]/90 dark:bg-[#221D18] shrink-0 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div
                className="w-11 h-11 rounded-2xl flex items-center justify-center text-white shadow-sm shrink-0"
                style={{ backgroundColor: areaColor }}
              >
                <Building2 className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-base sm:text-lg font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] truncate">
                    {areaSummary.area.name} — Visual Summary
                  </h2>
                  <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-white dark:bg-[#181411] border border-[#E6D7C3] dark:border-[#383028] text-[#6E665E] dark:text-[#A6998C]">
                    Rank #{areaRank} of {report.areaSummaries.length}
                  </span>
                  {areaSummary.area.capacity > 0 && (
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-[#F5EBDD] dark:bg-[#2C241E] text-[#6E665E] dark:text-[#A6998C]">
                      {areaSummary.area.capacity} seats capacity
                    </span>
                  )}
                </div>
                <p className="text-xs text-[#6E665E] dark:text-[#A6998C] mt-0.5 flex items-center gap-1.5 flex-wrap">
                  <Calendar className="w-3.5 h-3.5 text-[#A83232]" />
                  <span>{report.periodLabel}</span>
                  <span>•</span>
                  <span>{report.totalOperatingDays} operating day(s)</span>
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close area visual summary"
              className="p-2 rounded-xl border border-[#E6D7C3] dark:border-[#383028] bg-white dark:bg-[#181411] text-[#6E665E] hover:text-[#A83232] hover:border-[#A83232]/40 transition cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Quick Area Switcher Pills */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {report.areaSummaries.map((s) => {
              const sColor = getLiteraryAreaColor(s.area.code, s.area.color_hex);
              const isSelected = s.area.id === areaSummary.area.id;
              return (
                <button
                  key={s.area.id}
                  type="button"
                  onClick={() => onSelectArea(s.area.id)}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-semibold inline-flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap shrink-0 border ${
                    isSelected
                      ? 'bg-[#332F2B] text-white border-[#332F2B] shadow-2xs dark:bg-[#A83232] dark:border-[#A83232]'
                      : 'bg-white dark:bg-[#181411] text-[#6E665E] dark:text-[#A6998C] border-[#E6D7C3] dark:border-[#383028] hover:border-[#A83232]/50 hover:text-[#332F2B]'
                  }`}
                >
                  <span
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: sColor }}
                  />
                  <span>{s.area.name}</span>
                </button>
              );
            })}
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
                {combinedTotal.toLocaleString()}
              </div>
              <div className="text-[11px] font-stat text-[#6E665E] dark:text-[#A6998C] mt-0.5">
                <span className="text-[#A83232] font-semibold">
                  {areaSummary.totalOccupancy.toLocaleString()}
                </span>{' '}
                students •{' '}
                <span className="text-[#9A6304] dark:text-[#F5D075] font-semibold">
                  {areaSummary.totalFacultyCount.toLocaleString()}
                </span>{' '}
                faculty
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-[#FAF5EE]/70 dark:bg-[#241F1A] border border-[#E6D7C3] dark:border-[#383028] relative overflow-hidden">
              <div className="h-1 w-full bg-[#71865A] absolute top-0 left-0" />
              <div className="flex items-center justify-between text-[11px] font-medium text-[#6E665E] dark:text-[#A6998C]">
                <span>Daily & Interval Avg</span>
                <Activity className="w-3.5 h-3.5 text-[#71865A]" />
              </div>
              <div className="text-xl sm:text-2xl font-stat font-bold text-[#332F2B] dark:text-[#F0E8DE] mt-1">
                {areaSummary.dailyAverage.toLocaleString()}
                <span className="text-xs font-normal text-[#6E665E] dark:text-[#A6998C]"> / day</span>
              </div>
              <div className="text-[11px] font-stat text-[#6E665E] dark:text-[#A6998C] mt-0.5">
                Avg {areaSummary.slotAverage.toLocaleString()} students per recorded slot
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-[#FFFBF2] dark:bg-[#231B0E] border border-[#E6D7C3] dark:border-[#383028] relative overflow-hidden">
              <div className="h-1 w-full bg-[#E7B84B] absolute top-0 left-0" />
              <div className="flex items-center justify-between text-[11px] font-medium text-[#6E665E] dark:text-[#A6998C]">
                <span>Peak & Seat Utilization</span>
                <Award className="w-3.5 h-3.5 text-[#9A6304]" />
              </div>
              <div className="text-xl sm:text-2xl font-stat font-bold text-[#9A6304] dark:text-[#F5D075] mt-1">
                {areaSummary.peakCount.toLocaleString()}
                <span className="text-xs font-normal text-[#6E665E] dark:text-[#A6998C]">
                  {' '}
                  ({areaSummary.utilizationPercent}% util.)
                </span>
              </div>
              <div className="text-[11px] font-stat text-[#6E665E] dark:text-[#A6998C] mt-0.5 truncate">
                Peak slot: {areaSummary.peakSlot}
                {areaSummary.peakDate !== '—' ? ` · ${areaSummary.peakDate}` : ''}
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-[#FAF5EE]/70 dark:bg-[#241F1A] border border-[#E6D7C3] dark:border-[#383028] relative overflow-hidden">
              <div
                className="h-1 w-full absolute top-0 left-0"
                style={{ backgroundColor: areaColor }}
              />
              <div className="flex items-center justify-between text-[11px] font-medium text-[#6E665E] dark:text-[#A6998C]">
                <span>LIRC Share & Completion</span>
                <BarChart3 className="w-3.5 h-3.5" style={{ color: areaColor }} />
              </div>
              <div className="text-xl sm:text-2xl font-stat font-bold text-[#332F2B] dark:text-[#F0E8DE] mt-1">
                {areaSummary.sharePercent}%
                <span className="text-xs font-normal text-[#6E665E] dark:text-[#A6998C]">
                  {' '}
                  of traffic
                </span>
              </div>
              <div className="text-[11px] font-stat text-[#6E665E] dark:text-[#A6998C] mt-0.5">
                {areaSummary.recordedSlotsCount}/{areaSummary.expectedSlotsCount} slots (
                {areaSummary.completionRate}%)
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
                title="Visitor Composition"
                subtitle="Students vs. Faculty in this area"
                slices={visitorMixSlices}
                centerPrimary={combinedTotal.toLocaleString()}
                centerSecondary="Combined"
              />

              <SvgDonutPieChart
                title="Share of LIRC Occupancy"
                subtitle={`${areaSummary.area.name} vs. other zones`}
                slices={lircShareSlices}
                centerPrimary={`${areaSummary.sharePercent}%`}
                centerSecondary={areaSummary.area.name}
              />

              <SvgDonutPieChart
                title="Time-of-Day Distribution"
                subtitle="Combined visitors by shift window"
                slices={periodSlices}
                centerPrimary={combinedTotal.toLocaleString()}
                centerSecondary="By Period"
              />
            </div>
          </div>

          {/* BAR & TREND GRAPHS SECTION */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Hourly Occupancy Bar Graph */}
            <div className="lg:col-span-6 p-5 rounded-2xl bg-[#FAF5EE]/70 dark:bg-[#241F1A] border border-[#E6D7C3] dark:border-[#383028] flex flex-col justify-between">
              <div>
                <div className="flex flex-wrap items-start justify-between gap-2 mb-4 pb-3 border-b border-[#E6D7C3] dark:border-[#383028]">
                  <div>
                    <h4 className="text-sm font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] flex items-center gap-1.5">
                      <BarChart3 className="w-4 h-4 text-[#A83232]" />
                      <span>Hourly Occupancy Graph</span>
                    </h4>
                    <p className="text-[11px] text-[#6E665E] dark:text-[#A6998C] mt-0.5">
                      Hourly totals for {areaSummary.area.name}
                    </p>
                  </div>
                  {peakAreaHour && (
                    <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-[#F1F5EE] dark:bg-[#1E2A19] text-[#455436] dark:text-[#A7C48B] border border-[#71865A]/40">
                      Peak: {peakAreaHour.shortLabel} ({peakAreaHour.combined.toLocaleString()})
                    </span>
                  )}
                </div>

                <div className="h-44 flex items-end gap-2 pt-4 pb-2 border-b border-[#E6D7C3] dark:border-[#383028] overflow-x-auto">
                  {areaHourlyRows.map((h) => {
                    const heightPct =
                      h.combined > 0
                        ? Math.max(8, Math.round((h.combined / maxHourlyCombined) * 100))
                        : 2;
                    const studentSharePct =
                      h.combined > 0 ? Math.round((h.students / h.combined) * 100) : 100;
                    const isPeak = peakAreaHour?.hourKey === h.hourKey && h.combined > 0;
                    return (
                      <div
                        key={h.hourKey}
                        className="flex-1 min-w-[36px] h-full flex flex-col justify-end items-center group"
                        title={`${h.label}: ${h.students.toLocaleString()} students, ${h.faculty.toLocaleString()} faculty (avg ${h.average}/slot)`}
                      >
                        <span className="text-[10px] font-stat font-bold text-[#332F2B] dark:text-[#F0E8DE] mb-1">
                          {h.combined.toLocaleString()}
                        </span>
                        <div
                          className="w-full max-w-[32px] rounded-t-md overflow-hidden flex flex-col justify-end transition-all duration-300"
                          style={{ height: `${heightPct}%` }}
                        >
                          {h.combined === 0 ? (
                            <div className="w-full h-full bg-[#E6D7C3] dark:bg-[#383028]" />
                          ) : (
                            <>
                              {h.faculty > 0 && (
                                <div
                                  className="w-full bg-[#E7B84B]"
                                  style={{ height: `${100 - studentSharePct}%` }}
                                />
                              )}
                              <div
                                className="w-full transition-colors"
                                style={{
                                  height: `${studentSharePct}%`,
                                  backgroundColor: isPeak ? '#71865A' : areaColor,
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
                    <span className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: areaColor }} />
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

            {/* 30-Minute Interval Trend Curve */}
            <div className="lg:col-span-6 p-5 rounded-2xl bg-[#FAF5EE]/70 dark:bg-[#241F1A] border border-[#E6D7C3] dark:border-[#383028] flex flex-col justify-between">
              <div>
                <div className="flex flex-wrap items-start justify-between gap-2 mb-3 pb-3 border-b border-[#E6D7C3] dark:border-[#383028]">
                  <div>
                    <h4 className="text-sm font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] flex items-center gap-1.5">
                      <TrendingUp className="w-4 h-4 text-[#A83232]" />
                      <span>30-Minute Interval Trend</span>
                    </h4>
                    <p className="text-[11px] text-[#6E665E] dark:text-[#A6998C] mt-0.5">
                      {hoveredSlot
                        ? `${hoveredSlot.label}: ${hoveredSlot.students.toLocaleString()} students, ${hoveredSlot.faculty.toLocaleString()} faculty${hoveredSlot.isExcluded ? ' (Excluded)' : ''}`
                        : 'Hover any interval point to inspect exact occupancy'}
                    </p>
                  </div>
                  <span className="text-[11px] font-stat font-semibold px-2.5 py-1 rounded-full bg-white dark:bg-[#181411] border border-[#E6D7C3] dark:border-[#383028] text-[#6E665E] dark:text-[#A6998C]">
                    {areaSlotRows.length} slots
                  </span>
                </div>

                {slotPoints.length === 0 ? (
                  <div className="h-44 flex items-center justify-center text-xs text-[#6E665E]">
                    No 30-minute interval definitions available.
                  </div>
                ) : (
                  <div className="w-full overflow-x-auto">
                    <svg
                      viewBox={`0 0 ${svgWidth} ${svgHeight}`}
                      className="w-full min-w-[440px] h-44"
                    >
                      <defs>
                        <linearGradient id={`areaGrad-${areaSummary.area.id}`} x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor={areaColor} stopOpacity="0.32" />
                          <stop offset="100%" stopColor={areaColor} stopOpacity="0.02" />
                        </linearGradient>
                      </defs>

                      {/* Horizontal Grid Lines */}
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
                              {combinedTotal === 0 && frac > 0 ? '' : labelVal}
                            </text>
                          </g>
                        );
                      })}

                      {/* Area Under Curve */}
                      {areaPath && (
                        <path d={areaPath} fill={`url(#areaGrad-${areaSummary.area.id})`} />
                      )}

                      {/* Trend Line */}
                      {linePath && (
                        <path
                          d={linePath}
                          fill="none"
                          stroke={areaColor}
                          strokeWidth="2.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      )}

                      {/* Data Points */}
                      {slotPoints.map((pt) => {
                        const isHovered = hoveredSlotIdx === pt.idx;
                        const showXLabel =
                          pt.idx % 4 === 0 || pt.idx === slotPoints.length - 1;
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
                                stroke={areaColor}
                                strokeOpacity="0.35"
                                strokeDasharray="3 3"
                              />
                            )}
                            <circle
                              cx={pt.x}
                              cy={pt.y}
                              r={isHovered ? 5.5 : pt.combined > 0 ? 3.5 : 2.5}
                              fill={pt.isExcluded ? '#E7B84B' : areaColor}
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
              </div>

              <div className="flex items-center justify-between text-[11px] text-[#6E665E] dark:text-[#A6998C] pt-3">
                <span className="inline-flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-[#A83232]" />
                  <span>Full 30-min interval trajectory</span>
                </span>
                {combinedTotal === 0 && (
                  <span className="italic">No occupancy entries recorded in this period yet</span>
                )}
              </div>
            </div>
          </div>

          {/* Daily Trend Bar Graph (Shown whenever period spans multiple days) */}
          {areaDailyRows.length > 1 && (
            <div className="p-5 rounded-2xl bg-[#FAF5EE]/70 dark:bg-[#241F1A] border border-[#E6D7C3] dark:border-[#383028]">
              <div className="flex flex-wrap items-start justify-between gap-2 mb-4 pb-3 border-b border-[#E6D7C3] dark:border-[#383028]">
                <div>
                  <h4 className="text-sm font-heading font-bold text-[#332F2B] dark:text-[#F0E8DE] flex items-center gap-1.5">
                    <Calendar className="w-4 h-4 text-[#71865A]" />
                    <span>Daily Occupancy Trend — {areaSummary.area.name}</span>
                  </h4>
                  <p className="text-[11px] text-[#6E665E] dark:text-[#A6998C] mt-0.5">
                    Day-by-day totals across {areaDailyRows.length} operating day(s)
                  </p>
                </div>
                <span className="text-xs font-stat font-bold text-[#A83232] bg-[#FDF3F3] dark:bg-[#331717] border border-[#A83232]/25 px-3 py-1 rounded-full">
                  Combined: {combinedTotal.toLocaleString()}
                </span>
              </div>

              <div className="h-40 flex items-end gap-1.5 pt-4 pb-2 border-b border-[#E6D7C3] dark:border-[#383028] overflow-x-auto">
                {areaDailyRows.map((d) => {
                  const heightPct =
                    d.combined > 0
                      ? Math.max(8, Math.round((d.combined / maxDailyCombined) * 100))
                      : 2;
                  const studentSharePct =
                    d.combined > 0 ? Math.round((d.students / d.combined) * 100) : 100;
                  return (
                    <div
                      key={d.date}
                      className="flex-1 min-w-[26px] h-full flex flex-col justify-end items-center group"
                      title={`${d.formattedDate} (${d.dayOfWeek}): ${d.students.toLocaleString()} students, ${d.faculty.toLocaleString()} faculty`}
                    >
                      <span className="opacity-0 group-hover:opacity-100 transition text-[10px] font-stat font-bold text-[#332F2B] dark:text-[#F0E8DE] mb-0.5">
                        {d.combined.toLocaleString()}
                      </span>
                      <div
                        className="w-full max-w-[28px] rounded-t-md overflow-hidden flex flex-col justify-end transition-all"
                        style={{ height: `${heightPct}%` }}
                      >
                        {d.combined === 0 ? (
                          <div className="w-full h-full bg-[#E6D7C3] dark:bg-[#383028]" />
                        ) : (
                          <>
                            {d.faculty > 0 && (
                              <div
                                className="w-full bg-[#E7B84B]"
                                style={{ height: `${100 - studentSharePct}%` }}
                              />
                            )}
                            <div
                              className="w-full"
                              style={{ height: `${studentSharePct}%`, backgroundColor: areaColor }}
                            />
                          </>
                        )}
                      </div>
                      <span className="text-[10px] font-stat text-[#6E665E] dark:text-[#A6998C] mt-1">
                        {d.date.slice(5)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
