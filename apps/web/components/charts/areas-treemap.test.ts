import { describe, expect, test } from 'vitest';
import {
  type AreasTreemapData,
  buildAreasTreemap,
  drawableModules,
  escapeHtml,
  estimateTileSizes,
  shareTier,
  summarizeTreemap,
  type TreemapNode,
} from './areas-treemap';
import { mixColors, readChartTheme } from './palette';

const values: Record<string, string> = {
  '--fg': '#18181b',
  '--surface': '#ffffff',
  '--border': '#e4e4e7',
  '--warn': '#fab219',
  '--series-1': '#2a78d6',
  '--series-2': '#eb6834',
  '--series-other': '#a1a1aa',
};
const theme = readChartTheme({ getPropertyValue: (name) => values[name] ?? '#000000' });
const motion = { reducedMotion: false, patterns: false };

const data: AreasTreemapData = {
  modules: [
    {
      path: 'packages/core',
      name: 'core',
      lines: 2000,
      ownerSlot: 2,
      ownerName: 'Grace',
      ownerShare: 0.4,
      risk: 'none',
    },
    {
      path: 'apps/web',
      name: 'web',
      lines: 1200,
      ownerSlot: 1,
      ownerName: 'Ada',
      ownerShare: 0.62,
      risk: 'single_owner',
    },
    {
      path: 'packages/old',
      name: 'old',
      lines: 350,
      ownerSlot: null,
      ownerName: 'Zed',
      ownerShare: 0.9,
      risk: 'orphaned',
    },
    {
      path: '',
      name: '(root)',
      lines: 0,
      ownerSlot: null,
      ownerName: null,
      ownerShare: null,
      risk: 'none',
    },
  ],
};

function nodes(): TreemapNode[] {
  const option = buildAreasTreemap(data, theme, motion);
  const series = option.series as { data: TreemapNode[] }[];
  return series[0]?.data ?? [];
}

describe('buildAreasTreemap', () => {
  test('draws one tile per module with lines, largest first, area = lines', () => {
    expect(nodes().map((node) => [node.name, node.value])).toEqual([
      ['core', 2000],
      ['web', 1200],
      ['old', 350],
    ]);
    expect(drawableModules(data)).toHaveLength(3);
  });

  test('colours tiles by the top owner slot and Others in neutral gray', () => {
    expect(nodes().map((node) => node.itemStyle.color)).toEqual(['#eb6834', '#2a78d6', '#a1a1aa']);
  });

  test('outlines risk modules with a thick dashed line in the text colour, the rest surface-bordered', () => {
    expect(
      nodes().map((node) => [
        node.itemStyle.borderColor,
        node.itemStyle.borderWidth,
        node.itemStyle.borderType,
      ]),
    ).toEqual([
      ['#ffffff', 2, 'solid'],
      ['#18181b', 3, 'dashed'],
      ['#18181b', 3, 'dashed'],
    ]);
  });

  test('hides the label of tiles too small to read, and truncates the rest', () => {
    // Old has 350 of 3,550 lines: 9.9% of the area. At 600 x 200 px it is a 60 x 200 px tile in the
    // last column (labelled); at 120 x 100 px it is 1,183 px² (below the 2,400 px² limit).
    const wide = buildAreasTreemap(data, theme, { ...motion, width: 600, height: 200 });
    const narrow = buildAreasTreemap(data, theme, { ...motion, width: 120, height: 100 });
    const labels = (option: typeof wide) => {
      const first = (
        option.series as {
          data: TreemapNode[];
          label: { formatter: (p: unknown) => string; overflow: string; ellipsis: string };
        }[]
      )[0];
      return {
        shown: first?.data.map((node) => first.label.formatter({ data: node }) !== ''),
        overflow: first?.label.overflow,
        ellipsis: first?.label.ellipsis,
      };
    };
    expect(labels(wide).shown).toEqual([true, true, true]);
    // Old is a 12 px sliver there (under the area limit, too); core and web share one column.
    expect(labels(narrow).shown).toEqual([true, true, false]);
    expect(labels(wide)).toMatchObject({ overflow: 'truncate', ellipsis: '…' });
  });

  test('a thin sliver on a narrow screen gets no label, however much area it has', () => {
    // At 300 x 100 px the old module is about 30 px wide: 2,958 px², but a label would be cut to a
    // stub, so the tile stays unlabelled (the tooltip and the table name it).
    const option = buildAreasTreemap(data, theme, { ...motion, width: 300, height: 100 });
    const first = (
      option.series as { data: TreemapNode[]; label: { formatter: (p: unknown) => string } }[]
    )[0];
    expect(first?.data.map((node) => first.label.formatter({ data: node }) !== '')).toEqual([
      true,
      true,
      false,
    ]);
  });

  test('tile sizes: the squarified rows fill the box and the first tile is the biggest', () => {
    const sizes = estimateTileSizes([2000, 1200, 350], 600, 200) ?? [];
    expect(sizes).toHaveLength(3);
    const total = sizes.reduce((sum, size) => sum + size.width * size.height, 0);
    expect(total).toBeCloseTo(600 * 200, 4);
    expect(sizes[0]?.width).toBeCloseTo(338.03, 1);
    expect(estimateTileSizes([1, 2], 0, 100)).toBeNull();
    expect(estimateTileSizes([0, 0], 100, 100)).toBeNull();
  });

  test('labels carry the module, its lines and a risk line with an icon and words', () => {
    const option = buildAreasTreemap(data, theme, motion);
    const series = option.series as { label: { formatter: (p: unknown) => string } }[];
    const format = series[0]?.label.formatter;
    const [core, web, old] = nodes();
    expect(format?.({ data: core })).toBe('core\n2,000 lines');
    expect(format?.({ data: web })).toBe('web\n1,200 lines\n▲ Single owner');
    expect(format?.({ data: old })).toBe('old\n350 lines\n▲ Orphaned');
  });

  test('keeps the node path for navigation and clicks do not zoom', () => {
    expect(nodes().map((node) => node.path)).toEqual(['packages/core', 'apps/web', 'packages/old']);
    const series = buildAreasTreemap(data, theme, motion).series as { nodeClick: boolean }[];
    expect(series[0]?.nodeClick).toBe(false);
  });

  test('the tooltip escapes repository-controlled names', () => {
    const hostile: AreasTreemapData = {
      modules: [
        {
          path: 'x',
          name: '<img src=x onerror=alert(1)>',
          lines: 10,
          ownerSlot: 1,
          ownerName: '"><script>',
          ownerShare: 0.5,
          risk: 'none',
        },
      ],
    };
    const option = buildAreasTreemap(hostile, theme, motion);
    const tooltip = option.tooltip as { formatter: (p: unknown) => string };
    const series = option.series as { data: TreemapNode[] }[];
    const html = tooltip.formatter({ data: series[0]?.data[0] });
    expect(html).not.toContain('<img');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).toContain('Top owner: &quot;&gt;&lt;script&gt;');
    // The full path is in the tooltip, escaped too.
    expect(html).toContain('<code>x</code>');
  });

  test('animation follows reduced motion', () => {
    expect(buildAreasTreemap(data, theme, motion).animation).toBe(true);
    expect(buildAreasTreemap(data, theme, { reducedMotion: true, patterns: false }).animation).toBe(
      false,
    );
  });
});

describe('summarizeTreemap', () => {
  test('states module count, total lines and how many are at risk', () => {
    expect(summarizeTreemap(data)).toBe(
      'Modules by lines of code: 3 modules, 3,550 lines in total, 2 at risk. Select a module to open it.',
    );
  });
});

describe('escapeHtml', () => {
  test('escapes the five HTML special characters', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;',
    );
  });
});

describe('person view', () => {
  const tile = (path: string, personShare: number, risk: 'none' | 'orphaned' = 'none') => ({
    path,
    name: path,
    lines: 3000,
    ownerSlot: 1,
    ownerName: null,
    ownerShare: null,
    risk,
    personShare,
  });
  const person: AreasTreemapData = {
    personName: '<Ada>',
    summaryNote: 'Shaded by share.',
    modules: [tile('a', 0.66), tile('b', 0.3), tile('c', 0.05, 'orphaned'), tile('d', 0)],
  };
  const accentTheme = { ...theme, accent: '#256abf' };
  const nodesOf = (data: AreasTreemapData) =>
    (buildAreasTreemap(data, accentTheme, motion).series as { data: TreemapNode[] }[])[0]?.data ??
    [];

  test('the share steps are under 15%, 15% to 50% and over 50%, gray for none', () => {
    expect(shareTier(0)).toBeNull();
    expect(shareTier(0.0001)?.id).toBe('low');
    expect(shareTier(0.1499)?.id).toBe('low');
    expect(shareTier(0.15)?.id).toBe('mid');
    expect(shareTier(0.5)?.id).toBe('mid');
    expect(shareTier(0.5001)?.id).toBe('high');
    expect(shareTier(1)?.id).toBe('high');
  });

  test('tiles are shaded by the share in three accent steps, whatever the owner slot', () => {
    const byPath = Object.fromEntries(nodesOf(person).map((n) => [n.path, n.itemStyle.color]));
    expect(byPath.a).toBe('#256abf');
    expect(byPath.b).toBe(mixColors('#256abf', '#ffffff', 0.65));
    expect(byPath.c).toBe(mixColors('#256abf', '#ffffff', 0.35));
    expect(byPath.d).toBe('#a1a1aa');
    expect(new Set([byPath.a, byPath.b, byPath.c, byPath.d]).size).toBe(4);
  });

  test('the tile label says the share; no label share for a module they hold none of', () => {
    const labelOf = (path: string) => {
      const option = buildAreasTreemap(person, accentTheme, motion);
      const series = (option.series as { label: { formatter: (p: unknown) => string } }[])[0];
      const node = nodesOf(person).find((n) => n.path === path);
      return series?.label.formatter({ data: { ...node, showLabel: true } });
    };
    expect(labelOf('a')).toContain('66% theirs');
    expect(labelOf('c')).toContain('5.0% theirs');
    expect(labelOf('c')).toContain('▲ Orphaned');
    expect(labelOf('d')).not.toContain('theirs');
  });

  test('the tooltip names the person, escaped, and the share of the own files', () => {
    const option = buildAreasTreemap(person, theme, motion);
    const formatter = (option.tooltip as { formatter: (p: unknown) => string }).formatter;
    const [a, , , d] = nodesOf(person);
    expect(formatter({ data: a })).toContain('&lt;Ada&gt; holds 66% of its own files');
    expect(formatter({ data: a })).not.toContain('<Ada>');
    expect(formatter({ data: d })).toContain('holds none of it');
  });

  test('the summary carries the note', () => {
    expect(summarizeTreemap(person)).toContain('Shaded by share.');
  });
});
