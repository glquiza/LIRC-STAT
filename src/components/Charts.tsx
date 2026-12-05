import React, { useMemo, useState } from 'react';
import { PieChart as PieChartIcon } from 'lucide-react';
import {
  AreaStatisticalSummary,
  DailyStatisticalRow,
  HourlyStatisticalRow,
  MonthlyStatisticalRow,
} from '../types/lirc';
import { getLiteraryAreaColor } from '../utils/statistics';
import { getOperatingHoursWindow } from '../utils/timeSlots';

export const AreaComparisonChart: React.FC<{
  areaSummaries: AreaStatisticalSummary[];
  periodLabel: string;
}> = ({ areaSummaries, periodLabel }) => {
  const maxTotal = Math.max(...areaSummaries.map((s) => s.totalOccupancy), 1);

  return (
    <div className="literary-card p-6">
      <div className="flex items-start justify-between gap-2 mb-5 pb-3 border-b border-[#E6D7C3]">
        <div>
          <h3 className="text-base font-heading font-bold text-[#332F2B]">
            Occupancy by Library Area
          </h3>
          <p className="text-xs text-[#6E665E] mt-0.5">{periodLabel}</p>
        </div>
        <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-[#F5EBDD] text-[#332F2B] border border-[#E6D7C3]">
          6 Monitored Zones
        </span>
      </div>

      <div className="space-y-4">
        {areaSummaries.map((item) => {
          const widthPct =
            item.totalOccupancy > 0
              ? Math.max(4, Math.round((item.totalOccupancy / maxTotal) * 100))
              : 0;
          const color = getLiteraryAreaColor(item.area.code, item.area.color_hex);

          return (
            <div key={item.area.id}>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="font-semibold text-[#332F2B] flex items-center gap-2">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: color }}
                  />
                  {item.area.name}
                  <span className="text-[11px] font-normal text-[#6E665E]">
                    ({item.utilizationPercent}% util.)
                  </span>
                </span>
                <span className="font-stat font-bold text-[#332F2B] inline-flex items-center gap-1.5">
                  <span>
                    {item.totalOccupancy.toLocaleString()}{' '}
                    <span className="text-[#6E665E] font-normal">({item.sharePercent}%)</span>
                  </span>
                  {item.totalFacultyCount > 0 && (
                    <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[#FEF9EC] text-[#7D5B06] border border-[#E7B84B]/50">
                      +{item.totalFacultyCount.toLocaleString()} fac
                    </span>
                  )}
                </span>
              </div>
              <div className="w-full h-2.5 rounded-full bg-[#F5EBDD] overflow-hidden">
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
  );
};

export const HourlyOccupancyChart: React.FC<{
  hourlyBreakdown: HourlyStatisticalRow[];
  periodLabel: string;
  peakHourLabel?: string | null;
}> = ({ hourlyBreakdown, periodLabel, peakHourLabel }) => {
  const maxVal = Math.max(...hourlyBreakdown.map((h) => h.totalOccupancy), 1);
  const windowLabel = getOperatingHoursWindow().windowLabel;

  return (
    <div className="literary-card p-6 flex flex-col justify-between">
      <div>
        <div className="flex flex-wrap items-start justify-between gap-2 mb-5 pb-3 border-b border-[#E6D7C3]">
          <div>
            <h3 className="text-base font-heading font-bold text-[#332F2B]">
              Hourly Occupancy ({windowLabel})
            </h3>
            <p className="text-xs text-[#6E665E] mt-0.5">{periodLabel}</p>
          </div>
          {peakHourLabel && (
            <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-[#F1F5EE] text-[#455436] border border-[#71865A]/40">
              Peak Hour: {peakHourLabel}
            </span>
          )}
        </div>

        <div className="h-48 flex items-end gap-2 pt-5 pb-2 border-b border-[#E6D7C3] overflow-x-auto">
          {hourlyBreakdown.map((h) => {
            const heightPct =
              h.totalOccupancy > 0 ? Math.max(8, Math.round((h.totalOccupancy / maxVal) * 100)) : 2;
            const isPeak = peakHourLabel === h.label && h.totalOccupancy > 0;
            return (
              <div
                key={h.hourKey}
                className="flex-1 min-w-[38px] h-full flex flex-col justify-end items-center group"
                title={
                  h.totalFacultyCount > 0
                    ? `${h.label}: ${h.totalOccupancy.toLocaleString()} students, ${h.totalFacultyCount.toLocaleString()} faculty (${h.averagePerSlot} avg/slot)`
                    : `${h.label}: ${h.totalOccupancy.toLocaleString()} students (${h.averagePerSlot} avg/slot)`
                }
              >
                <span className="text-[10px] font-stat font-bold text-[#332F2B] mb-1">
                  {h.totalOccupancy > 0 ? h.totalOccupancy.toLocaleString() : '0'}
                  {h.totalFacultyCount > 0 && (
                    <span className="block text-[9px] font-semibold text-[#7D5B06]">
                      +{h.totalFacultyCount}f
                    </span>
                  )}
                </span>
                <div
                  className={`w-full max-w-[34px] rounded-t-md transition-all duration-300 ${
                    isPeak
                      ? 'bg-[#71865A]'
                      : 'bg-[#A83232] group-hover:bg-[#8E2828]'
                  }`}
                  style={{ height: `${heightPct}%` }}
                />
                <span className="text-[10px] font-medium text-[#6E665E] mt-1.5 whitespace-nowrap">
                  {h.shortLabel}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      <div className="flex items-center justify-between text-[11px] text-[#6E665E] pt-3">
        <span>Combined student counts across all 6 library areas</span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-sm bg-[#71865A]" /> Sage Green = Busiest Hour
        </span>
      </div>
    </div>
  );
};

export const DailyTrendChart: React.FC<{
  dailyBreakdown: DailyStatisticalRow[];
  periodLabel: string;
  overallTotal: number;
}> = ({ dailyBreakdown, periodLabel, overallTotal }) => {
  const maxDay = Math.max(...dailyBreakdown.map((d) => d.dailyTotal), 1);

  return (
    <div className="literary-card p-6 flex flex-col justify-between">
      <div>
        <div className="flex items-start justify-between gap-2 mb-5 pb-3 border-b border-[#E6D7C3]">
          <div>
            <h3 className="text-base font-heading font-bold text-[#332F2B]">
              Daily Occupancy Trend
            </h3>
            <p className="text-xs text-[#6E665E] mt-0.5">{periodLabel}</p>
          </div>
          <span className="text-xs font-stat font-bold text-[#A83232] bg-[#FDF3F3] border border-[#A83232]/25 px-3 py-1 rounded-full">
            Total: {overallTotal.toLocaleString()}
          </span>
        </div>

        {dailyBreakdown.length === 0 ? (
          <div className="h-40 flex items-center justify-center text-xs text-[#6E665E]">
            No daily records for this period.
          </div>
        ) : (
          <div className="h-44 flex items-end gap-1.5 pt-5 pb-2 border-b border-[#E6D7C3] overflow-x-auto">
            {dailyBreakdown.map((dRow) => {
              const heightPct =
                dRow.dailyTotal > 0
                  ? Math.max(8, Math.round((dRow.dailyTotal / maxDay) * 100))
                  : 2;
              const dayLabel = dRow.date.slice(5);
              return (
                <div
                  key={dRow.date}
                  className="flex-1 min-w-[24px] h-full flex flex-col justify-end items-center group"
                  title={
                    dRow.dailyFacultyTotal > 0
                      ? `${dRow.formattedDate}: ${dRow.dailyTotal.toLocaleString()} students, ${dRow.dailyFacultyTotal.toLocaleString()} faculty (${dRow.missingSlots} missing)`
                      : `${dRow.formattedDate}: ${dRow.dailyTotal.toLocaleString()} students (${dRow.missingSlots} missing)`
                  }
                >
                  <span className="opacity-0 group-hover:opacity-100 transition text-[10px] font-stat font-bold text-[#332F2B] mb-0.5">
                    {dRow.dailyTotal.toLocaleString()}
                  </span>
                  <div
                    className={`w-full max-w-[28px] rounded-t-md transition-all ${
                      dRow.missingSlots > 0
                        ? 'bg-[#E7B84B] hover:bg-[#D1A237]'
                        : 'bg-[#71865A] hover:bg-[#5E704A]'
                    }`}
                    style={{ height: `${heightPct}%` }}
                  />
                  <span className="text-[10px] font-stat text-[#6E665E] mt-1">{dayLabel}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="flex items-center gap-5 text-[11px] text-[#6E665E] pt-3">
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-[#71865A]" /> Complete Day
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-[#E7B84B]" /> Pending / Missing Intervals
        </span>
      </div>
    </div>
  );
};

export const MonthlySummaryChart: React.FC<{
  monthlyBreakdown: MonthlyStatisticalRow[];
}> = ({ monthlyBreakdown }) => {
  const maxVal = Math.max(...monthlyBreakdown.map((m) => m.monthlyTotal), 1);

  return (
    <div className="literary-card p-6">
      <div className="mb-5 pb-3 border-b border-[#E6D7C3]">
        <h3 className="text-base font-heading font-bold text-[#332F2B]">Monthly Totals</h3>
        <p className="text-xs text-[#6E665E] mt-0.5">
          Consolidated monthly occupancy across all six areas
        </p>
      </div>

      {monthlyBreakdown.length === 0 ? (
        <div className="py-10 text-center text-xs text-[#6E665E]">No monthly data yet.</div>
      ) : (
        <div className="space-y-4">
          {monthlyBreakdown.map((m) => {
            const widthPct = Math.max(6, Math.round((m.monthlyTotal / maxVal) * 100));
            return (
              <div key={m.yearMonth}>
                <div className="flex items-center justify-between text-xs mb-1.5">
                  <span className="font-semibold text-[#332F2B]">
                    {m.label}{' '}
                    <span className="text-[#6E665E] font-normal">
                      ({m.operatingDays} days · avg {m.dailyAverage.toLocaleString()}/day)
                    </span>
                  </span>
                  <span className="font-stat font-bold text-[#A83232] inline-flex items-center gap-1.5">
                    <span>{m.monthlyTotal.toLocaleString()}</span>
                    {m.monthlyFacultyTotal > 0 && (
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[#FEF9EC] text-[#7D5B06] border border-[#E7B84B]/50">
                        +{m.monthlyFacultyTotal.toLocaleString()} fac
                      </span>
                    )}
                  </span>
                </div>
                <div className="w-full h-2.5 rounded-full bg-[#F5EBDD] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#A83232] transition-all duration-500"
                    style={{ width: `${widthPct}%` }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export interface PieSlice {
  id: string;
  label: string;
  value: number;
  color: string;
  highlight?: boolean;
  sublabel?: string;
}

export const SvgDonutPieChart: React.FC<{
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
