import { describe, expect, it } from 'vitest';
import { allowedSeries, automaticCandidates, decideMatch, splitOnecNumber, type ActiveLink, type OnecCandidate } from './bazis-onec-match';

const doc = (refKey: string, number: string): OnecCandidate => ({ sourceId: 1, refKey, number });
const auto = (refKey: string): ActiveLink => ({ linkId: 7, kind: 'linked', origin: 'auto', sourceId: 1, refKey });

describe('splitOnecNumber', () => {
  it('reads the series however it is written', () => {
    expect(splitOnecNumber('Распил-9824')).toEqual({ series: 'распил', tail: 9824 });
    expect(splitOnecNumber('М Рас-9506')).toEqual({ series: 'мрас', tail: 9506 });
    expect(splitOnecNumber('рас - 21300 ')).toEqual({ series: 'рас', tail: 21300 });
    expect(splitOnecNumber('распи77')).toEqual({ series: 'распи', tail: 77 });
    expect(splitOnecNumber('МДФ-648')).toEqual({ series: 'мдф', tail: 648 });
    expect(splitOnecNumber('Штраф')).toEqual({ series: 'штраф', tail: null });
    expect(splitOnecNumber(null)).toEqual({ series: '', tail: null });
  });
});

describe('automaticCandidates', () => {
  it('keeps the saw series for an ordinary folder and only «БР» for a «БР-N» folder', () => {
    const all = [doc('a', 'Распил-648'), doc('b', 'МДФ-648'), doc('c', 'БР-648'), doc('d', '648')];
    expect(automaticCandidates(all, '').map((item) => item.refKey)).toEqual(['a']);
    expect(automaticCandidates(all, 'бр').map((item) => item.refKey)).toEqual(['c']);
    expect(allowedSeries('базисраскрой')).toContain('распил');
  });
});

describe('decideMatch', () => {
  it('links the only candidate and waits otherwise', () => {
    expect(decideMatch([doc('a', 'Распил-1')], null)).toEqual({ action: 'link', candidate: doc('a', 'Распил-1'), close: null });
    expect(decideMatch([], null)).toEqual({ action: 'keep', state: 'not_found' });
    expect(decideMatch([doc('a', 'Рас-1'), doc('b', 'М Рас-1')], null)).toEqual({ action: 'keep', state: 'ambiguous' });
  });

  it('follows 1C for a link it made itself', () => {
    expect(decideMatch([doc('A', 'Рас-1')], auto('a'))).toEqual({ action: 'keep', state: 'linked' });
    expect(decideMatch([doc('b', 'Рас-1')], auto('a'))).toEqual({ action: 'link', candidate: doc('b', 'Рас-1'), close: { linkId: 7, reason: 'changed_in_onec' } });
    expect(decideMatch([doc('a', 'Рас-1'), doc('b', 'М Рас-1')], auto('a'))).toEqual({ action: 'close', linkId: 7, reason: 'ambiguous', state: 'ambiguous' });
    expect(decideMatch([], auto('a'))).toEqual({ action: 'close', linkId: 7, reason: 'not_found', state: 'not_found' });
  });

  it('never touches what a person decided', () => {
    const manual: ActiveLink = { linkId: 7, kind: 'linked', origin: 'manual', sourceId: 1, refKey: 'a' };
    const none: ActiveLink = { linkId: 8, kind: 'not_in_onec', origin: 'manual', sourceId: null, refKey: null };
    expect(decideMatch([doc('b', 'Рас-1')], manual)).toEqual({ action: 'keep', state: 'linked' });
    expect(decideMatch([], manual)).toEqual({ action: 'keep', state: 'linked' });
    expect(decideMatch([doc('b', 'Рас-1')], none)).toEqual({ action: 'keep', state: 'not_in_onec' });
  });
});
