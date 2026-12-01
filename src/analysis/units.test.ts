import { describe, it, expect } from 'vitest';
import { formatDistance, roomDimensionsInMetres, toMetres } from './units.js';

describe('units', () => {
  it('converts feet to metres and leaves metres alone', () => {
    expect(toMetres(10, 'ft')).toBeCloseTo(3.048, 6);
    expect(toMetres(10, 'm')).toBe(10);
  });

  it('converts room dimensions given in feet to metres', () => {
    const metres = roomDimensionsInMetres({ length: 20, width: 15, height: 9, unit: 'ft' });

    expect(metres.length).toBeCloseTo(6.096, 6);
    expect(metres.width).toBeCloseTo(4.572, 6);
    expect(metres.height).toBeCloseTo(2.7432, 6);
    expect(metres).not.toHaveProperty('unit');
  });

  it('formats a distance in the requested unit, or in both when none is known', () => {
    expect(formatDistance(0.6096, 'm')).toBe('0.61 m');
    expect(formatDistance(0.6096, 'ft')).toBe('2.0 ft');
    expect(formatDistance(0.6096)).toBe('0.61 m (2.0 ft)');
  });
});
