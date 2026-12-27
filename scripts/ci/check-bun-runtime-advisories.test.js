import { expect, test } from 'bun:test';
import { describeAdvisory, findUnpatchedBunAdvisories } from './check-bun-runtime-advisories.mjs';

const advisory = (id, vulnerability, extra = {}) => ({ ghsa_id: id, severity: 'high', summary: id, vulnerabilities: [vulnerability], ...extra });

test('a pinned Bun below a published fix is reported', () => {
    const found = findUnpatchedBunAdvisories('1.4.4', [advisory('GHSA-p268-p2w7-qr8x', { patched_versions: '1.4.5' })]);
    expect(found.map((item) => item.id)).toEqual(['GHSA-p268-p2w7-qr8x']);
});

test('a pinned Bun at or above every fix passes', () => {
    const advisories = [
        advisory('GHSA-p268-p2w7-qr8x', { patched_versions: '1.4.5' }),
        advisory('GHSA-cf8x-9m69-3gg3', { patched_versions: '1.4.4' }),
    ];
    expect(findUnpatchedBunAdvisories('1.4.5', advisories)).toEqual([]);
});

test('the vulnerable range decides when it is given', () => {
    const ranged = advisory('GHSA-range', { vulnerable_version_range: '>= 1.3.0, < 1.3.9', patched_versions: '1.3.9' });
    expect(findUnpatchedBunAdvisories('1.4.5', [ranged])).toEqual([]);
    expect(findUnpatchedBunAdvisories('1.3.2', [ranged]).map((item) => item.id)).toEqual(['GHSA-range']);
});

test('withdrawn advisories and unreadable pins are handled', () => {
    expect(findUnpatchedBunAdvisories('1.4.4', [advisory('GHSA-gone', { patched_versions: '1.4.5' }, { withdrawn_at: '2026-11-20T00:00:00Z' })])).toEqual([]);
    expect(() => findUnpatchedBunAdvisories('latest', [])).toThrow('Unreadable pinned Bun version');
});

const affectedIds = (pinned, vulnerability) => findUnpatchedBunAdvisories(pinned, [advisory('GHSA-shape', vulnerability)])
    .filter((item) => !item.unreadable)
    .map((item) => item.id);

test.each([
    ['1.4.4', '>= 1.3.0, < 1.3.10 || >= 1.4.0, < 1.4.5', true],
    ['1.3.9', '>= 1.3.0, < 1.3.10 || >= 1.4.0, < 1.4.5', true],
    ['1.3.10', '>= 1.3.0, < 1.3.10 || >= 1.4.0, < 1.4.5', false],
    ['1.4.5', '>= 1.3.0, < 1.3.10 || >= 1.4.0, < 1.4.5', false],
    ['1.4.4', '< 1.3.10||>=1.4.0,<1.4.5', true],
    ['1.4.4', '>= 1.3.14, < 1.4.4', false],
    ['1.4.3', '>= 1.3.14, < 1.4.4', true],
    ['1.4.4', '>= 1.4.0 < 1.4.5', true],
    ['1.4.5', ' >= v1.4.0 < v1.4.5 ', false],
    ['1.4.4', '>= 1.4.0', true],
    ['1.4.4', '1.4.3, 1.4.4', true],
    ['1.4.5', '1.4.3, 1.4.4', false],
    ['1.4.4', '= 1.4.4', true],
])('Bun %s against the range "%s" is affected: %p', (pinned, range, affected) => {
    expect(affectedIds(pinned, { vulnerable_version_range: range, patched_versions: '1.3.10, 1.4.5' })).toEqual(affected ? ['GHSA-shape'] : []);
    expect(findUnpatchedBunAdvisories(pinned, [advisory('GHSA-shape', { vulnerable_version_range: range })]).some((item) => item.unreadable)).toBe(false);
});

test.each([
    ['1.4.4', '1.3.10, 1.4.5', true],
    ['1.4.5', '1.3.10, 1.4.5', false],
    ['1.3.10', '1.3.10, 1.4.5', false],
    ['1.3.9', '1.4.5, 1.3.10', true],
    ['1.2.0', '1.3.10, 1.4.5', true],
    ['1.5.0', '1.3.10, 1.4.5', false],
    ['1.4.4', '1.3.10 || 1.4.5', true],
    ['1.4.4', '>= 1.4.5', true],
])('without a range, Bun %s against the fixed versions "%s" is affected: %p', (pinned, patched, affected) => {
    for (const vulnerable_version_range of [undefined, null, '']) {
        expect(affectedIds(pinned, { vulnerable_version_range, patched_versions: patched })).toEqual(affected ? ['GHSA-shape'] : []);
    }
});

test.each([
    [{ vulnerable_version_range: '<= 1.3.x', patched_versions: '1.4.0' }, '<= 1.3.x'],
    [{ vulnerable_version_range: '< 1.3.10, >= 1.4.0 < 1.4.5', patched_versions: '1.3.10, 1.4.5' }, '< 1.3.10, >= 1.4.0 < 1.4.5'],
    [{ vulnerable_version_range: '1.3.0 - 1.4.4' }, '1.3.0 - 1.4.4'],
    [{ vulnerable_version_range: '>= 1.3.0, < 1.3.10 ||' }, '>= 1.3.0, < 1.3.10 ||'],
    [{ vulnerable_version_range: '> 1.4.4-canary.1' }, '> 1.4.4-canary.1'],
    [{ patched_versions: '1.3.10, 1.4.?' }, '1.3.10, 1.4.?'],
    [{ patched_versions: null }, 'no versions given'],
])('an advisory that cannot be read is reported and never passes: %p', (vulnerability, text) => {
    expect(findUnpatchedBunAdvisories('1.4.5', [advisory('GHSA-odd', vulnerability)])).toEqual([
        expect.objectContaining({ id: 'GHSA-odd', unreadable: text }),
    ]);
});

test('an unreadable advisory does not hide an unpatched one', () => {
    const found = findUnpatchedBunAdvisories('1.4.4', [
        advisory('GHSA-odd', { vulnerable_version_range: 'all' }),
        advisory('GHSA-real', { vulnerable_version_range: '< 1.4.5', patched_versions: '1.4.5' }),
    ]);
    expect(found.map(describeAdvisory('1.4.4'))).toEqual([
        'GHSA-odd (high) has version text this check cannot read ("all"); compare it with Bun 1.4.4 by hand and teach the check this form: GHSA-odd',
        'GHSA-real (high) affects Bun 1.4.4; fixed in 1.4.5: GHSA-real',
    ]);
});
