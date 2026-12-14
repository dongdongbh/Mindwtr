import { expect, test } from 'bun:test';
import { findUnpatchedBunAdvisories } from './check-bun-runtime-advisories.mjs';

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
