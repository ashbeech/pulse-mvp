// Concept: one chart component for the whole app. ECharts draws to a canvas, so new points do not create DOM nodes.
// Every chart also has a table view, because a canvas cannot be read by a screen reader.
import { useEffect, useMemo, useRef, useState } from 'react';
import { LineChart } from 'echarts/charts';
import { GridComponent, MarkLineComponent, TooltipComponent } from 'echarts/components';
import { init, use, type EChartsType } from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { formatClock } from './format.ts';

use([LineChart, GridComponent, MarkLineComponent, TooltipComponent, CanvasRenderer]);

export type ChartSeries = { name: string; /** A CSS variable, so light and dark themes each use their own step. */ color: string; points: [number, number][] };
export type ChartMarker = { at: number; label: string };
export type TimeChartProps = {
  title: string;
  /** The current value, shown large beside the title. */
  value?: string;
  unit: string;
  series: ChartSeries[];
  max?: number;
  height?: number;
  markers?: ChartMarker[];
  loading?: boolean;
  digits?: number;
  /** Fixes the time axis, so several charts line up. */
  from?: number;
  to?: number;
};

function useDarkTheme(): boolean {
  const query = useMemo(() => window.matchMedia('(prefers-color-scheme: dark)'), []);
  const [dark, setDark] = useState(query.matches);
  useEffect(() => {
    const update = () => setDark(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [query]);
  return dark;
}

export function TimeChart({ title, value, unit, series, max, height = 180, markers = [], loading = false, digits = 1, from, to }: TimeChartProps) {
  const element = useRef<HTMLDivElement>(null);
  const chart = useRef<EChartsType | null>(null);
  const [showTable, setShowTable] = useState(false);
  const dark = useDarkTheme();
  const hasData = series.some((item) => item.points.length > 0);

  useEffect(() => {
    if (showTable || !element.current) return;
    const instance = init(element.current);
    chart.current = instance;
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(element.current);
    return () => {
      observer.disconnect();
      instance.dispose();
      chart.current = null;
    };
  }, [showTable]);

  useEffect(() => {
    if (!chart.current || !element.current) return;
    const style = getComputedStyle(element.current);
    const token = (name: string) => style.getPropertyValue(name).trim();
    const [ink, grid, surface] = [token('--text-secondary'), token('--grid'), token('--surface')];
    const font = { color: ink, fontFamily: style.fontFamily, fontSize: 11 };
    chart.current.setOption(
      {
        animation: false,
        grid: { left: unit === '%' ? 44 : 62, right: 14, top: 14, bottom: 24 },
        xAxis: {
          type: 'time', ...(from === undefined ? {} : { min: from }), ...(to === undefined ? {} : { max: to }), axisLine: { lineStyle: { color: grid } }, axisTick: { show: false }, splitLine: { show: false },
          splitNumber: from === undefined ? 6 : 4,
          // Short windows need seconds. Longer ones read better without them.
          axisLabel: { ...font, hideOverlap: true, formatter: (value: number) => (from === undefined ? formatClock(value).replace(/:\d\d(?=\D*$)/, '') : formatClock(value)) },
        },
        yAxis: {
          type: 'value', min: 0, minInterval: digits === 0 ? 1 : 0, ...(max === undefined ? { splitNumber: 4 } : { max, interval: max / 4 }),
          axisLabel: { ...font, formatter: (value: number) => `${value.toLocaleString()}${unit}` }, splitLine: { lineStyle: { color: grid } },
        },
        tooltip: {
          trigger: 'axis', backgroundColor: surface, borderColor: grid, padding: [8, 10],
          axisPointer: { type: 'line', lineStyle: { color: ink, width: 1, type: 'solid' } },
          formatter: (items: { value: [number, number]; seriesIndex: number }[]) => tooltip(items, series, unit, digits),
        },
        series: series.map((item, index) => ({
          type: 'line', name: item.name, data: item.points, showSymbol: false, symbolSize: 8, connectNulls: false,
          lineStyle: { width: 2, color: token(item.color), cap: 'round', join: 'round' },
          itemStyle: { color: token(item.color), borderColor: surface, borderWidth: 2 },
          ...(index === 0 && markers.length > 0
            ? {
                markLine: {
                  silent: true, symbol: 'none', lineStyle: { color: ink, width: 1, type: 'solid', opacity: 0.6 },
                  label: { ...font, formatter: ({ name }: { name: string }) => name, position: 'end', distance: 2, rotate: 0 },
                  data: markers.map((marker) => ({ name: marker.label, xAxis: marker.at })),
                },
              }
            : {}),
        })),
      },
      { replaceMerge: ['series'] },
    );
  }, [series, markers, max, unit, digits, from, to, dark, showTable]);

  return (
    <section className="card chart-card" aria-label={title}>
      <header className="card-header">
        <h3>{title}</h3>
        {value !== undefined && <span className="chart-value numeric">{value}</span>}
        {series.length > 1 && (
          <ul className="legend">
            {series.map((item) => (
              <li key={item.name}><span className="legend-line" style={{ background: `var(${item.color})` }} />{item.name}</li>
            ))}
          </ul>
        )}
        <button type="button" className="text-button push-right" onClick={() => setShowTable(!showTable)}>
          {showTable ? 'Show chart' : 'Show table'}
        </button>
      </header>
      {showTable ? (
        <SeriesTable series={series} unit={unit} height={height} digits={digits} />
      ) : (
        <div className="chart-frame" style={{ height }}>
          <div ref={element} className={loading ? 'chart is-loading' : 'chart'} />
          {!hasData && <p className="chart-empty">{loading ? 'Loading…' : 'No data yet'}</p>}
        </div>
      )}
    </section>
  );
}

/** Built from DOM nodes with textContent, so a label can never be treated as HTML. */
function tooltip(items: { value: [number, number]; seriesIndex: number }[], series: ChartSeries[], unit: string, digits: number): HTMLElement {
  const root = document.createElement('div');
  root.className = 'chart-tooltip';
  const add = (parent: HTMLElement, tag: string, text: string, className = '') => {
    const node = parent.appendChild(document.createElement(tag));
    node.textContent = text;
    node.className = className;
    return node;
  };
  add(root, 'div', formatClock(items[0]?.value[0] ?? 0), 'chart-tooltip-time');
  for (const item of items) {
    const definition = series[item.seriesIndex];
    if (!definition) continue;
    const row = add(root, 'div', '', 'chart-tooltip-row');
    add(row, 'span', '', 'legend-line').style.background = `var(${definition.color})`;
    add(row, 'strong', `${item.value[1].toFixed(digits)}${unit}`);
    add(row, 'span', definition.name);
  }
  return root;
}

function SeriesTable({ series, unit, height, digits }: { series: ChartSeries[]; unit: string; height: number; digits: number }) {
  const times = [...new Set(series.flatMap((item) => item.points.map(([at]) => at)))].sort((a, b) => b - a);
  const values = series.map((item) => new Map(item.points));
  return (
    <div className="table-scroll" style={{ height }}>
      <table className="plain-table">
        <thead><tr><th>Time</th>{series.map((item) => <th key={item.name} className="number">{item.name}</th>)}</tr></thead>
        <tbody>
          {times.map((at) => (
            <tr key={at}>
              <td>{formatClock(at)}</td>
              {values.map((points, i) => <td key={i} className="number">{points.has(at) ? `${points.get(at)!.toFixed(digits)}${unit}` : ''}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
