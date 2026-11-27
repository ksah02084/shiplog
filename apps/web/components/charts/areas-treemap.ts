import type { TreemapSeriesOption } from 'echarts/charts';
import type { TooltipComponentOption } from 'echarts/components';
import type { ComposeOption } from 'echarts/core';
import { formatInteger, formatPercent, formatShare } from '../../lib/format';
import { type ChartTheme, mixColors, seriesColor } from './palette';
import type { BuildOptions } from './weekly-bars';

/** Pixel size of the treemap, for hiding labels on tiles too small to read. */
export interface TreemapBuildOptions extends BuildOptions {
  height?: number;
}

/** Tiles with less area than this (about 60 x 40 px) get no label. */
export const MIN_LABEL_AREA = 2400;

export type AreasTreemapOption = ComposeOption<TreemapSeriesOption | TooltipComponentOption>;

export type ModuleRisk = 'none' | 'single_owner' | 'orphaned';

export const RISK_LABELS: Record<Exclude<ModuleRisk, 'none'>, string> = {
  single_owner: 'Single owner',
  orphaned: 'Orphaned',
};

/** One module of the treemap: its size, who owns most of it and whether that is a risk. */
export interface TreemapModule {
  /** Directory path inside the repository; empty for the root module. */
  path: string;
  name: string;
  /** Source and test lines of the module's own files: the area of its tile. */
  lines: number;
  /** Colour slot of the top owner (1-7); `null` paints the neutral Others gray. */
  ownerSlot: number | null;
  ownerName: string | null;
  /** The top owner's share of the module's attributed lines, in [0, 1]. */
  ownerShare: number | null;
  risk: ModuleRisk;
  /**
   * Person view: the person's share of the module's own files, in [0, 1]. The tile is shaded in
   * three accent steps by this share (gray for none) and says the share. Absent: the tile takes
   * the top owner's slot colour.
   */
  personShare?: number;
}

/** A step of the person view's accent ramp. */
export interface ShareTier {
  id: 'low' | 'mid' | 'high';
  label: string;
  /** Weight of the accent over the surface colour. */
  weight: number;
}

/** The three steps of the person view's ramp, lightest first; no share at all is neutral gray. */
export const SHARE_TIERS: readonly [ShareTier, ShareTier, ShareTier] = [
  { id: 'low', label: 'Under 15%', weight: 0.35 },
  { id: 'mid', label: '15% to 50%', weight: 0.65 },
  { id: 'high', label: 'Over 50%', weight: 1 },
];

/** The ramp step of a share: under 15%, 15% up to 50%, over 50%; `null` for no share at all. */
export function shareTier(share: number): ShareTier | null {
  if (!(share > 0)) return null;
  if (share > 0.5) return SHARE_TIERS[2];
  return share >= 0.15 ? SHARE_TIERS[1] : SHARE_TIERS[0];
}

/** Input DTO of the areas treemap and its table alternative (UI 2.4). */
export interface AreasTreemapData {
  modules: readonly TreemapModule[];
  /** Person view: whose share `personShare` is; the tooltip names them. */
  personName?: string;
  /** Wording of the chart's accessible name, after "Modules by lines of code". */
  summaryNote?: string;
}

/** The `data` of a drawn node; the click handler reads `path` to navigate. */
export interface TreemapNode {
  name: string;
  value: number;
  path: string;
  /** False for tiles too small for their label to be read; the tooltip and table still name them. */
  showLabel: boolean;
  risk: ModuleRisk;
  ownerName: string | null;
  ownerShare: number | null;
  /** Person view: the person's share of the module's own files. */
  personShare: number | null;
  personName: string | null;
  itemStyle: {
    color: string;
    borderColor: string;
    borderWidth: number;
    borderType: 'solid' | 'dashed';
  };
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Module names come from the repository, so tooltip HTML escapes them. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

/** Tiles worth drawing: a module without lines of its own has no area. */
export function drawableModules(data: AreasTreemapData): TreemapModule[] {
  return data.modules.filter((module) => module.lines > 0);
}

/** A short text summary for the chart's accessible name. */
export function summarizeTreemap(data: AreasTreemapData): string {
  const modules = drawableModules(data);
  const total = modules.reduce((sum, module) => sum + module.lines, 0);
  const atRisk = modules.filter((module) => module.risk !== 'none').length;
  const risk = atRisk > 0 ? `, ${atRisk} at risk` : '';
  return `Modules by lines of code: ${modules.length} modules, ${formatInteger(total)} lines in total${risk}.${data.summaryNote ? ` ${data.summaryNote}` : ''} Select a module to open it.`;
}

/** A tile narrower than this, or shorter than `MIN_LABEL_HEIGHT`, gets no label: it would be cut to a stub. */
export const MIN_LABEL_WIDTH = 56;
export const MIN_LABEL_HEIGHT = 36;

/** The treemap series' `squareRatio`: the aspect ratio rows aim for (the golden ratio, 1.618, is the chart's own default). */
const SQUARE_RATIO = 1.4;

export interface TileSize {
  width: number;
  height: number;
}

/**
 * Estimated pixel size of each tile of a squarified treemap (values largest first, laid out in
 * rows along the shorter side of what is left), the way the chart lays them out. Used only to
 * decide which tiles are big enough for a label, so thin slivers on a narrow screen stay unlabelled
 * (the tooltip and the table still name them). Unknown sizes (0) give `null`: label everything.
 */
export function estimateTileSizes(
  values: readonly number[],
  width: number,
  height: number,
): TileSize[] | null {
  const total = values.reduce((sum, value) => sum + value, 0);
  if (width <= 0 || height <= 0 || total <= 0) return null;
  const areas = values.map((value) => (value / total) * width * height);
  const sizes: TileSize[] = [];
  let w = width;
  let h = height;
  let start = 0;
  // The chart's own measure of how far a row is from the target shape (`squareRatio`, below).
  const worst = (row: readonly number[], side: number): number => {
    const sum = row.reduce((a, b) => a + b, 0);
    const f = side * side * SQUARE_RATIO;
    return Math.max((f * Math.max(...row)) / (sum * sum), (sum * sum) / (f * Math.min(...row)));
  };
  while (start < areas.length) {
    const side = Math.min(w, h);
    let end = start + 1;
    while (
      end < areas.length &&
      worst(areas.slice(start, end + 1), side) <= worst(areas.slice(start, end), side)
    ) {
      end += 1;
    }
    const row = areas.slice(start, end);
    const thick = row.reduce((a, b) => a + b, 0) / side;
    for (const area of row) {
      const length = area / thick;
      sizes.push(w >= h ? { width: thick, height: length } : { width: length, height: thick });
    }
    if (w >= h) w -= thick;
    else h -= thick;
    start = end;
  }
  return sizes;
}

function canLabel(size: TileSize | null): boolean {
  if (size === null) return true;
  return (
    size.width * size.height >= MIN_LABEL_AREA &&
    size.width >= MIN_LABEL_WIDTH &&
    size.height >= MIN_LABEL_HEIGHT
  );
}

function tileColor(module: TreemapModule, theme: ChartTheme): string {
  if (module.personShare === undefined) return seriesColor(theme, module.ownerSlot);
  const tier = shareTier(module.personShare);
  return tier ? mixColors(theme.accent, theme.surface, tier.weight) : theme.other;
}

function toNode(
  module: TreemapModule,
  theme: ChartTheme,
  size: TileSize | null,
  personName: string | null,
): TreemapNode {
  const atRisk = module.risk !== 'none';
  return {
    name: module.name,
    value: module.lines,
    path: module.path,
    showLabel: canLabel(size),
    risk: module.risk,
    ownerName: module.ownerName,
    ownerShare: module.ownerShare,
    personShare: module.personShare ?? null,
    personName,
    itemStyle: {
      color: tileColor(module, theme),
      // Risk is a thick dashed outline in the text colour, which contrasts with every slot colour
      // in both themes, and always comes with the "▲ label" line, so it never rests on colour.
      borderColor: atRisk ? theme.fg : theme.surface,
      borderWidth: atRisk ? 3 : 2,
      borderType: atRisk ? 'dashed' : 'solid',
    },
  };
}

function nodeLabel(node: TreemapNode): string {
  const risk = node.risk === 'none' ? '' : `\n▲ ${RISK_LABELS[node.risk]}`;
  const theirs =
    node.personShare !== null && node.personShare > 0
      ? `\n${formatShare(node.personShare)} theirs`
      : '';
  return `${node.name}\n${formatInteger(node.value)} lines${theirs}${risk}`;
}

function nodeTooltip(node: TreemapNode): string {
  const owner =
    node.personShare !== null
      ? `<br/>${escapeHtml(node.personName ?? 'This person')} holds ${
          node.personShare > 0 ? `${formatShare(node.personShare)} of its own files` : 'none of it'
        }`
      : node.ownerName
        ? `<br/>Top owner: ${escapeHtml(node.ownerName)}${
            node.ownerShare === null ? '' : ` (${formatPercent(node.ownerShare)})`
          }`
        : '';
  const risk = node.risk === 'none' ? '' : `<br/>▲ ${RISK_LABELS[node.risk]}`;
  const where = node.path === '' ? '(root)' : node.path;
  return `<strong>${escapeHtml(node.name)}</strong><br/><code>${escapeHtml(where)}</code><br/>${formatInteger(node.value)} lines${owner}${risk}`;
}

/**
 * Modules treemap (UI 2.4): tile area = lines of the module's own files, tile colour = the top
 * owner's person slot (neutral gray for anyone outside the seven slots). Single-owner and orphaned
 * modules get a thick warning outline and a "▲ label" line. Pure: colours come from `theme`.
 */
export function buildAreasTreemap(
  data: AreasTreemapData,
  theme: ChartTheme,
  options: TreemapBuildOptions,
): AreasTreemapOption {
  const modules = drawableModules(data);
  const sorted = [...modules].sort((a, b) => b.lines - a.lines || a.path.localeCompare(b.path));
  const sizes = estimateTileSizes(
    sorted.map((module) => module.lines),
    options.width ?? 0,
    options.height ?? 0,
  );
  const nodes = sorted.map((module, index) =>
    toNode(module, theme, sizes?.[index] ?? null, data.personName ?? null),
  );
  return {
    animation: !options.reducedMotion,
    textStyle: { color: theme.fg, fontFamily: theme.fontFamily },
    tooltip: {
      trigger: 'item',
      confine: true,
      backgroundColor: theme.surface,
      borderColor: theme.border,
      textStyle: { color: theme.fg, fontFamily: theme.fontFamily },
      formatter: (params) => {
        const node = (params as { data?: TreemapNode }).data;
        return node ? nodeTooltip(node) : '';
      },
    },
    series: [
      {
        type: 'treemap',
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        roam: false,
        // A click navigates to the module; it must not zoom into the tile.
        nodeClick: false,
        breadcrumb: { show: false },
        squareRatio: SQUARE_RATIO,
        itemStyle: { borderRadius: 4, gapWidth: 2, borderColor: theme.surface },
        label: {
          show: true,
          position: 'insideTopLeft',
          color: theme.fg,
          fontFamily: theme.fontFamily,
          fontSize: 12,
          lineHeight: 16,
          // The outline keeps the text legible on every slot colour.
          textBorderColor: theme.surface,
          textBorderWidth: 3,
          // A label wider than its tile is cut with an ellipsis instead of spilling over.
          overflow: 'truncate',
          ellipsis: '…',
          formatter: (params) => {
            const node = (params as { data?: TreemapNode }).data;
            return node?.showLabel ? nodeLabel(node) : '';
          },
        },
        emphasis: { itemStyle: { borderColor: theme.fg, borderWidth: 3 } },
        data: nodes,
      },
    ],
  };
}
