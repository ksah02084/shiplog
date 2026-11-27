import type { DashboardModule, PersonSlot } from '@shiplog/db/read';
import { describe, expect, test } from 'vitest';
import { refreshState, slotOf, toTreemapData, toWeeklyBarsData } from './dashboard-view';

const slots: PersonSlot[] = [
  { personId: 10, slot: 1, identity: 'ada', displayName: 'Ada' },
  { personId: 20, slot: 2, identity: 'bo', displayName: 'Bo' },
];

describe('toWeeklyBarsData', () => {
  test('keys series by person id and keeps Others last', () => {
    const data = toWeeklyBarsData({
      weeks: ['2026-03-02'],
      activity: {
        metric: 'commits',
        series: [
          { personId: 10, name: 'Ada', slot: 1, values: [3] },
          { personId: null, name: 'Others', slot: null, values: [1] },
        ],
      },
    });
    expect(data).toEqual({
      metric: 'commits',
      weeks: ['2026-03-02'],
      series: [
        { key: '10', name: 'Ada', slot: 1, values: [3] },
        { key: 'others', name: 'Others', slot: null, values: [1] },
      ],
    });
  });
});

describe('person colours', () => {
  test('a person keeps the same slot whatever else is on the page', () => {
    expect(slotOf(20, slots)).toBe(2);
    expect(slotOf(20, [...slots].reverse())).toBe(2);
    expect(slotOf(99, slots)).toBeNull();
    expect(slotOf(null, slots)).toBeNull();
  });

  test('the treemap colours a module by its top owner slot', () => {
    const module: DashboardModule = {
      areaId: 1,
      path: 'apps/web',
      name: 'web',
      isRoot: false,
      ownershipLines: 1200,
      topOwner: { personId: 20, identity: 'bo', displayName: 'Bo' },
      topOwnerShare: 0.6,
      topOwnerLastActiveAt: null,
      busFactor: 1,
      risk: 'single_owner',
      coverage: 1,
    };
    const unowned: DashboardModule = { ...module, path: 'x', topOwner: null, risk: 'none' };
    const { modules } = toTreemapData([module, unowned], slots);
    expect(modules[0]).toMatchObject({
      path: 'apps/web',
      lines: 1200,
      ownerSlot: 2,
      ownerName: 'Bo',
      risk: 'single_owner',
    });
    expect(modules[1]).toMatchObject({ ownerSlot: null, ownerName: null });
  });
});

describe('refreshState', () => {
  const finishedAt = new Date('2026-03-02T12:00:00Z');
  const base = { finishedAt, cooldownMinutes: 60, hasActiveRun: false };

  test('is available once the cooldown has passed', () => {
    expect(refreshState({ ...base, now: new Date('2026-03-02T13:00:01Z') })).toEqual({
      kind: 'available',
    });
  });

  test('is in cooldown until the cooldown ends', () => {
    expect(refreshState({ ...base, now: new Date('2026-03-02T12:30:00Z') })).toEqual({
      kind: 'cooldown',
      until: new Date('2026-03-02T13:00:00Z'),
    });
  });

  test('an active run wins over everything', () => {
    expect(
      refreshState({ ...base, hasActiveRun: true, now: new Date('2026-04-01T00:00:00Z') }),
    ).toEqual({ kind: 'active' });
  });

  test('a cooldown of zero never blocks', () => {
    expect(refreshState({ ...base, cooldownMinutes: 0, now: finishedAt })).toEqual({
      kind: 'available',
    });
  });
});
