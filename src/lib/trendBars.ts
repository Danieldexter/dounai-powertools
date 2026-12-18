// 用量趋势柱状图数据构建：把 TrendData 的 daily/hourly 行整理成 BarChart 需要的堆叠序列，
// 支持 Token 堆叠 / 消耗点数 / 模型占比 三种维度与 24h/7d/14d/30d 四个时间窗。
import type { DailyRow, HourlyRow, TrendData } from '../types';
import { compactTok, fmtPoints, pad, pointsOf } from './format';

export type BarRange = '24h' | '7d' | '14d' | '30d';
export type BarMetric = 'tokens' | 'points' | 'models';

export interface BarSeries {
  key: string;
  name: string;
  color: string;
}

export interface BarDatum {
  label: string;
  tip: string;
  /** 与 series 一一对应的堆叠值 */
  values: number[];
  turns?: number;
}

export const SERIES_PALETTE = [
  'rgb(var(--accent-rgb))',
  'rgb(var(--jade-rgb))',
  'rgb(var(--amber-rgb))',
  'rgb(var(--coral-rgb))',
  'var(--seg-skills)',
  'var(--seg-tools)',
  'var(--seg-sys)',
];

export const RANGE_LABELS: Record<BarRange, string> = {
  '24h': '24h',
  '7d': '7d',
  '14d': '14d',
  '30d': '30d',
};

export const RANGE_DAYS: Record<Exclude<BarRange, '24h'>, number> = { '7d': 7, '14d': 14, '30d': 30 };

export interface ModelShare {
  key: string;
  name: string;
  color: string;
  tokens: number;
  share: number;
}

export interface TrendBars {
  data: BarDatum[];
  series: BarSeries[];
  formatValue: (v: number) => string;
  unit: string;
  totals: { turns: number; inTok: number; outTok: number; points: number; costCny: number };
  /** 模型占比维度的窗口内模型份额（其它维度为空数组） */
  shares: ModelShare[];
}

export function shortModel(m: string): string {
  const name = (m || '').trim() || '未标注模型';
  const tail = name.includes('/') ? name.slice(name.lastIndexOf('/') + 1) : name;
  return tail.length > 18 ? tail.slice(0, 17) + '…' : tail;
}

function dayKeyOf(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 以「今天」为终点，向前 days 天的本地日期键（升序） */
export function lastDayKeys(days: number, now = new Date()): string[] {
  const out: string[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    out.push(dayKeyOf(d));
  }
  return out;
}

function aggregateDailyRows(rows: DailyRow[]): Map<string, DailyRow[]> {
  const map = new Map<string, DailyRow[]>();
  for (const r of rows) {
    if (!map.has(r.day)) map.set(r.day, []);
    map.get(r.day)!.push(r);
  }
  return map;
}

function sumDaily(rows: DailyRow[]) {
  let inTok = 0;
  let outTok = 0;
  let turns = 0;
  let costCny = 0;
  const models = new Map<string, number>();
  for (const r of rows) {
    inTok += r.in_tok;
    outTok += r.out_tok;
    turns += r.turns;
    costCny += r.cost_cny ?? 0;
    const m = (r.model || '').trim() || '未标注模型';
    models.set(m, (models.get(m) ?? 0) + r.in_tok + r.out_tok);
  }
  return { inTok, outTok, turns, costCny, models };
}

function sumHourly(row: HourlyRow | undefined) {
  return {
    inTok: row?.in_tok ?? 0,
    outTok: row?.out_tok ?? 0,
    turns: row?.turns ?? 0,
    costCny: row?.cost_cny ?? 0,
  };
}

/** 把模型 token 分布收敛为最多 maxN 个系列（尾部合并为「其他」） */
function modelSeries(modelTokens: Map<string, number>, maxN: number): { series: BarSeries[]; valuesOf: (m: Map<string, number>) => number[] } {
  const entries = Array.from(modelTokens.entries())
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1]);
  const series: BarSeries[] = [];
  entries.slice(0, maxN).forEach(([name], i) => {
    series.push({ key: name, name, color: SERIES_PALETTE[i % SERIES_PALETTE.length] });
  });
  if (entries.length > maxN) {
    series.push({ key: '__other__', name: '其他', color: 'rgb(var(--ink-rgb) / 0.35)' });
  }
  const valuesOf = (models: Map<string, number>) =>
    series.map((s) => {
      if (s.key !== '__other__') return models.get(s.key) ?? 0;
      let other = 0;
      for (const [m, v] of models) {
        if (!series.some((x) => x.key === m)) other += v;
      }
      return other;
    });
  return { series, valuesOf };
}

export function buildTrendBars(
  trend: TrendData,
  opts: { range: BarRange; metric: BarMetric; rate: number }
): TrendBars {
  const { range, metric, rate } = opts;
  const zeroTotals = { turns: 0, inTok: 0, outTok: 0, points: 0, costCny: 0 };

  // ---------- 24h：按小时分桶 ----------
  if (range === '24h') {
    const byHour = new Map<number, HourlyRow>();
    for (const h of trend.hourly) byHour.set(h.h, h);
    const rows = Array.from({ length: 24 }, (_, h) => ({ h, ...sumHourly(byHour.get(h)) }));
    const totals = rows.reduce(
      (acc, r) => ({
        turns: acc.turns + r.turns,
        inTok: acc.inTok + r.inTok,
        outTok: acc.outTok + r.outTok,
        costCny: acc.costCny + r.costCny,
        points: acc.points + pointsOf(r.costCny, rate),
      }),
      zeroTotals
    );

    if (metric === 'models') {
      // 小时数据没有模型维度：用今日 daily 行的模型分布画「今日各模型 Token」柱
      const todayKey = dayKeyOf(new Date());
      const todayRows = aggregateDailyRows(trend.daily).get(todayKey) ?? [];
      const agg = sumDaily(todayRows);
      const { series, valuesOf } = modelSeries(agg.models, 6);
      const tokenTotal = Array.from(agg.models.values()).reduce((a, b) => a + b, 0);
      const shares: ModelShare[] = series.map((s, i) => {
        const tokens = valuesOf(agg.models)[i] ?? 0;
        return { key: s.key, name: s.name, color: s.color, tokens, share: tokenTotal > 0 ? (tokens / tokenTotal) * 100 : 0 };
      });
      const data: BarDatum[] = series.map((s, i) => {
        const vals = valuesOf(agg.models);
        return {
          label: s.name === '其他' ? '其他' : shortModel(s.name),
          tip: s.name === '其他' ? '其他模型' : s.name,
          values: series.map((_, k) => (k === i ? vals[k] ?? 0 : 0)),
        };
      });
      return { data, series, formatValue: compactTok, unit: 'tok', totals, shares };
    }

    if (metric === 'points') {
      return {
        data: rows.map((r) => ({
          label: pad(r.h),
          tip: `${pad(r.h)}:00 – ${pad((r.h + 1) % 24)}:00`,
          values: [pointsOf(r.costCny, rate)],
          turns: r.turns,
        })),
        series: [{ key: 'points', name: '消耗点数', color: SERIES_PALETTE[0] }],
        formatValue: (v) => fmtPoints(v),
        unit: '点',
        totals,
        shares: [],
      };
    }

    return {
      data: rows.map((r) => ({
        label: pad(r.h),
        tip: `${pad(r.h)}:00 – ${pad((r.h + 1) % 24)}:00`,
        values: [r.inTok, r.outTok],
        turns: r.turns,
      })),
      series: [
        { key: 'in', name: '输入 tok', color: SERIES_PALETTE[0] },
        { key: 'out', name: '输出 tok', color: 'var(--seg-skills)' },
      ],
      formatValue: compactTok,
      unit: 'tok',
      totals,
      shares: [],
    };
  }

  // ---------- 7d / 14d / 30d：按天分桶 ----------
  const keys = lastDayKeys(RANGE_DAYS[range]);
  const byDay = aggregateDailyRows(trend.daily);
  const buckets = keys.map((day) => ({ day, ...sumDaily(byDay.get(day) ?? []) }));
  const totals = buckets.reduce(
    (acc, b) => ({
      turns: acc.turns + b.turns,
      inTok: acc.inTok + b.inTok,
      outTok: acc.outTok + b.outTok,
      costCny: acc.costCny + b.costCny,
      points: acc.points + pointsOf(b.costCny, rate),
    }),
    zeroTotals
  );

  if (metric === 'models') {
    const allModels = new Map<string, number>();
    for (const b of buckets) {
      for (const [m, v] of b.models) allModels.set(m, (allModels.get(m) ?? 0) + v);
    }
    const { series, valuesOf } = modelSeries(allModels, 5);
    const tokenTotal = Array.from(allModels.values()).reduce((a, b) => a + b, 0);
    const allVals = valuesOf(allModels);
    const shares: ModelShare[] = series.map((s, i) => {
      const tokens = allVals[i] ?? 0;
      return { key: s.key, name: s.name, color: s.color, tokens, share: tokenTotal > 0 ? (tokens / tokenTotal) * 100 : 0 };
    });
    const data: BarDatum[] = buckets.map((b) => ({
      label: b.day.slice(5),
      tip: b.day,
      values: valuesOf(b.models),
      turns: b.turns,
    }));
    return { data, series, formatValue: compactTok, unit: 'tok', totals, shares };
  }

  if (metric === 'points') {
    return {
      data: buckets.map((b) => ({
        label: b.day.slice(5),
        tip: b.day,
        values: [pointsOf(b.costCny, rate)],
        turns: b.turns,
      })),
      series: [{ key: 'points', name: '消耗点数', color: SERIES_PALETTE[0] }],
      formatValue: (v) => fmtPoints(v),
      unit: '点',
      totals,
      shares: [],
    };
  }

  return {
    data: buckets.map((b) => ({
      label: b.day.slice(5),
      tip: b.day,
      values: [b.inTok, b.outTok],
      turns: b.turns,
    })),
    series: [
      { key: 'in', name: '输入 tok', color: SERIES_PALETTE[0] },
      { key: 'out', name: '输出 tok', color: 'var(--seg-skills)' },
    ],
    formatValue: compactTok,
    unit: 'tok',
    totals,
    shares: [],
  };
}