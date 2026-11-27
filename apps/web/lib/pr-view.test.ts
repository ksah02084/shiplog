import { describe, expect, test } from 'vitest';
import { classificationDiffers } from './pr-view';

describe('classificationDiffers', () => {
  test('equal figures agree, whole differences do not', () => {
    expect(classificationDiffers(53, 53)).toBe(false);
    expect(classificationDiffers(53, 53.2)).toBe(false);
    expect(classificationDiffers(53, 40)).toBe(true);
    expect(classificationDiffers(0, 12)).toBe(true);
  });
});
