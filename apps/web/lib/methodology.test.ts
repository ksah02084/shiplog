import { readFile } from 'node:fs/promises';
import { METRIC_REGISTRY } from '@shiplog/core';
import { describe, expect, test } from 'vitest';
import { extractHeadings, headingIds, prepareMarkdown, slugify } from './methodology';

describe('prepareMarkdown', () => {
  test('lifts explicit anchors out of headings and keeps the heading text', () => {
    const { source, anchors } = prepareMarkdown(
      '### 3.1 Commits <a id="commits"></a>\ntext <b>not a heading</b>\n',
    );
    expect(source).toBe('### 3.1 Commits\ntext <b>not a heading</b>\n');
    expect(anchors.get('3.1 Commits')).toBe('commits');
  });
});

describe('slugify', () => {
  test('matches GitHub style slugs', () => {
    expect(slugify('8.4 PR to area')).toBe('84-pr-to-area');
    expect(slugify('Impact dimensions (no composite score)')).toBe(
      'impact-dimensions-no-composite-score',
    );
  });
});

describe('extractHeadings', () => {
  test('lists headings with ids, skips code fences, numbers repeats', () => {
    const markdown = '# Title\n## A\n```\n# not a heading\n```\n### B <a id="bee"></a>\n## A\n';
    expect(extractHeadings(markdown)).toEqual([
      { level: 1, text: 'Title', id: 'title' },
      { level: 2, text: 'A', id: 'a' },
      { level: 3, text: 'B', id: 'bee' },
      { level: 2, text: 'A', id: 'a-2' },
    ]);
  });
});

describe('docs/METRICS.md', () => {
  test('every registry anchor exists on the rendered methodology page', async () => {
    const ids = new Set(headingIds(await readFile('docs/METRICS.md', 'utf8')));
    for (const metric of Object.values(METRIC_REGISTRY)) {
      expect(ids.has(metric.docAnchor.slice(1)), `${metric.id} -> ${metric.docAnchor}`).toBe(true);
    }
  });
});
