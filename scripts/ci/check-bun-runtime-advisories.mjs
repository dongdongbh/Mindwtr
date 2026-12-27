import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const parseVersion = (value) => {
    const match = String(value).trim().match(/^v?(\d+)\.(\d+)\.(\d+)$/);
    return match ? match.slice(1, 4).map(Number) : null;
};

const compareVersions = (left, right) => {
    for (let index = 0; index < 3; index += 1) {
        if (left[index] !== right[index]) return left[index] - right[index];
    }
    return 0;
};

const COMPARISONS = {
    '<': (order) => order < 0,
    '<=': (order) => order <= 0,
    '>': (order) => order > 0,
    '>=': (order) => order >= 0,
    '=': (order) => order === 0,
};

const COMPARATOR = /\s*(<=|>=|<|>|=)?\s*(v?\d+\.\d+\.\d+)(?=[\s,<>=]|$)\s*,?/y;

const parseComparators = (text) => {
    const comparators = [];
    COMPARATOR.lastIndex = 0;
    while (COMPARATOR.lastIndex < text.length) {
        const match = COMPARATOR.exec(text);
        if (!match) return null;
        comparators.push({ operator: match[1] ?? '=', bound: parseVersion(match[2]) });
    }
    return comparators;
};

const parseRange = (range) => {
    const alternatives = [];
    for (const part of range.split('||')) {
        const comparators = parseComparators(part.trim());
        if (!comparators?.length) return null;
        if (comparators.every(({ operator }) => operator === '=')) {
            alternatives.push(...comparators.map((comparator) => [comparator]));
            continue;
        }
        const count = (direction) => comparators.filter(({ operator }) => operator.startsWith(direction)).length;
        if (count('=') > 0 || count('<') > 1 || count('>') > 1) return null;
        alternatives.push(comparators);
    }
    return alternatives;
};

const parsePatchedVersions = (text) => {
    const versions = text.split(/,|\|\|/).map((entry) => parseVersion(entry.trim().replace(/^>?=\s*/, '')));
    return versions.every(Boolean) ? versions : null;
};

const isBelowFix = (pinned, patchedVersions) => {
    const sameBranch = patchedVersions.filter(([major, minor]) => major === pinned[0] && minor === pinned[1]);
    const fixes = sameBranch.length > 0 ? sameBranch : patchedVersions;
    const requiredFix = fixes.reduce((highest, version) => (compareVersions(version, highest) > 0 ? version : highest));
    return compareVersions(pinned, requiredFix) < 0;
};

const assessVulnerability = (pinned, { vulnerable_version_range: rangeText, patched_versions: patchedText }) => {
    const range = rangeText?.trim();
    const patched = patchedText?.trim();
    if (range) {
        const alternatives = parseRange(range);
        if (!alternatives) return { unreadable: range };
        return { affected: alternatives.some((comparators) => comparators
            .every(({ operator, bound }) => COMPARISONS[operator](compareVersions(pinned, bound)))) };
    }
    if (!patched) return { unreadable: 'no versions given' };
    const patchedVersions = parsePatchedVersions(patched);
    return patchedVersions ? { affected: isBelowFix(pinned, patchedVersions) } : { unreadable: patched };
};

export function findUnpatchedBunAdvisories(pinnedVersion, advisories) {
    const pinned = parseVersion(pinnedVersion);
    if (!pinned) throw new Error(`Unreadable pinned Bun version: ${pinnedVersion}`);
    const reported = [];
    for (const advisory of advisories) {
        if (advisory.withdrawn_at) continue;
        const vulnerabilities = advisory.vulnerabilities?.length ? advisory.vulnerabilities : [{}];
        const assessments = vulnerabilities.map((vulnerability) => ({
            patched: vulnerability.patched_versions ?? null,
            ...assessVulnerability(pinned, vulnerability),
        }));
        const finding = assessments.find(({ affected }) => affected) ?? assessments.find(({ unreadable }) => unreadable);
        if (!finding) continue;
        reported.push({ id: advisory.ghsa_id, severity: advisory.severity, summary: advisory.summary,
            patched: finding.patched, ...(finding.unreadable ? { unreadable: finding.unreadable } : {}) });
    }
    return reported;
}

export const describeAdvisory = (pinned) => ({ id, severity, summary, patched, unreadable }) => (unreadable
    ? `${id} (${severity}) has version text this check cannot read ("${unreadable}"); compare it with Bun ${pinned} by hand and teach the check this form: ${summary}`
    : `${id} (${severity}) affects Bun ${pinned}; fixed in ${patched}: ${summary}`);

async function main() {
    const pinned = readFileSync('.bun-version', 'utf8').trim();
    const headers = { Accept: 'application/vnd.github+json' };
    if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    const response = await fetch('https://api.github.com/repos/oven-sh/bun/security-advisories?per_page=100&state=published', { headers });
    if (!response.ok) throw new Error(`Bun advisory lookup failed with HTTP ${response.status}`);
    const unpatched = findUnpatchedBunAdvisories(pinned, await response.json());
    if (unpatched.length === 0) {
        console.log(`Bun ${pinned} has every published security fix.`);
        return;
    }
    unpatched.map(describeAdvisory(pinned)).forEach((line) => console.error(line));
    if (unpatched.some(({ unreadable }) => !unreadable)) {
        console.error('Raise .bun-version and the oven/bun Docker base digests together.');
    }
    process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    main().catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
