import { describe, expect, it } from 'vitest';
import {
  manualSvgReworkComments,
  parseSvgCutUploadFileNameHints,
  svgCutUploadFileNameIsRework,
  svgCutUploadOrderNameFallbacks,
} from './svgCutUploadFilename';
import { svgFileNameOnlyOrderNames } from './svgUploadOrderNames';

describe('parseSvgCutUploadFileNameHints', () => {
  it('extracts machine and plus-separated order numbers', () => {
    expect(parseSvgCutUploadFileNameHints('CNC#2_2756+2776+2779+2790.svg')).toEqual({
      machineName: 'CNC#2',
      orderNames: ['2756', '2776', '2779', '2790'],
      materialName: null,
    });
  });

  it('extracts MDF thickness suffix', () => {
    expect(parseSvgCutUploadFileNameHints('CNC#1_2783-8MM.svg')).toEqual({
      machineName: 'CNC#1',
      orderNames: ['2783'],
      materialName: 'МДФ 8мм',
    });
  });

  it('extracts HDF material suffix without treating it as an order', () => {
    expect(parseSvgCutUploadFileNameHints('CNC#1_2777+2723-HDF.svg')).toEqual({
      machineName: 'CNC#1',
      orderNames: ['2777', '2723'],
      materialName: 'ХДФ',
    });
  });

  it('handles filename without material suffix', () => {
    expect(parseSvgCutUploadFileNameHints('CNC#1_2769+2767.svg')).toEqual({
      machineName: 'CNC#1',
      orderNames: ['2769', '2767'],
      materialName: null,
    });
  });

  it('extracts common non-MDF material suffixes', () => {
    expect(parseSvgCutUploadFileNameHints('CNC#1_2777-LDSP.svg')).toMatchObject({
      orderNames: ['2777'],
      materialName: 'ЛДСП',
    });
    expect(parseSvgCutUploadFileNameHints('CNC#1_2777+2723-FANERA12MM.svg')).toMatchObject({
      orderNames: ['2777', '2723'],
      materialName: 'Фанера 12мм',
    });
  });

  it('keeps the whole order name with a dash or letters', () => {
    expect(parseSvgCutUploadFileNameHints('CNC#2_3160-1+3179-18MM.svg')).toEqual({
      machineName: 'CNC#2',
      orderNames: ['3160-1', '3179'],
      materialName: 'МДФ 18мм',
    });
    expect(parseSvgCutUploadFileNameHints('CNC#1_1604-дубль+1499.svg').orderNames).toEqual(['1604-дубль', '1499']);
    expect(parseSvgCutUploadFileNameHints('CNC#1_3160-1.svg').orderNames).toEqual(['3160-1']);
    expect(parseSvgCutUploadFileNameHints('CNC#1_#3160+№3161.svg').orderNames).toEqual(['3160', '3161']);
    expect(parseSvgCutUploadFileNameHints('CNC#1_3160_3161.svg').orderNames).toEqual(['3160', '3161']);
  });
});

describe('SVG rework file names', () => {
  it('keeps the whole word as the order name and says the file is a rework', () => {
    expect(parseSvgCutUploadFileNameHints('CNC1_3284-peredelka.svg')).toEqual({
      machineName: 'CNC1', orderNames: ['3284-peredelka'], materialName: null,
    });
    expect(svgCutUploadFileNameIsRework('CNC1_3284-peredelka.svg')).toBe(true);
    expect(svgCutUploadFileNameIsRework('CNC1_3284-ПЕРЕДЕЛКА.svg')).toBe(true);
    expect(svgCutUploadFileNameIsRework('CNC1_3284.svg')).toBe(false);
  });

  it('falls back to the name without the rework word, then to its only number', () => {
    expect(svgCutUploadOrderNameFallbacks('3284-peredelka')).toEqual(['3284']);
    // "3284-1" and "3284" are different orders: two numbers give no number fallback.
    expect(svgCutUploadOrderNameFallbacks('3284-1-peredelka')).toEqual(['3284-1']);
    expect(svgCutUploadOrderNameFallbacks('1604-дубль-переделка')).toEqual(['1604-дубль', '1604']);
    expect(svgCutUploadOrderNameFallbacks('3284-брак')).toEqual(['3284']);
    expect(svgCutUploadOrderNameFallbacks('3284')).toEqual([]);
    expect(svgCutUploadOrderNameFallbacks('3284-3285')).toEqual([]);
    expect(svgCutUploadOrderNameFallbacks('123456789-брак')).toEqual([]);
    // A rework word inside the name is not removed: "3284-peredelka-2" must not become order "3284-2".
    expect(svgCutUploadOrderNameFallbacks('3284-peredelka-2')).toEqual([]);
    expect(svgCutUploadOrderNameFallbacks('1234567890-брак')).toEqual([]);
  });

  it('a file name naming a part label in another case is that label, not a file-name-only order', () => {
    const items = [{ orderName: '1604-дубль', detailNumber: 1 }];
    expect(svgFileNameOnlyOrderNames(items, ['1604-ДУБЛЬ'])).toEqual([]);
    expect(svgFileNameOnlyOrderNames(items, ['3284-peredelka'])).toEqual(['3284-peredelka']);
  });

  it('a rework upload carries «переделка» as its own comment', () => {
    expect(manualSvgReworkComments([], true)).toEqual(['переделка']);
    expect(manualSvgReworkComments(['брак кромки'], true)).toEqual(['переделка', 'брак кромки']);
    expect(manualSvgReworkComments(['переделки фасада'], true)).toEqual(['переделки фасада']);
    expect(manualSvgReworkComments(['x'.repeat(500)], true)).toEqual(['переделка', 'x'.repeat(500)]);
    expect(manualSvgReworkComments(['брак кромки'], false)).toEqual(['брак кромки']);
  });
});
