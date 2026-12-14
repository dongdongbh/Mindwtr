import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const parseVersion = (value) => {
    const match = String(value).trim().match(/^v?(\d+)\.(\d+)\.(\d+)/);
    return match ? match.slice(1, 4).map(Number) : null;
};

const compareVersions = (left, right) => {
    for (let index = 0; index < 3; index += 1) {
        if (left[index] !== right[index]) return left[index] - right[index];
    }
    return 0;
};

const satisfiesRange = (version, range) => {
    const clauses = String(range).split(',').map((clause) => clause.trim()).filter(Boolean);
    if (clauses.length === 0) return null;
    for (const clause of clauses) {
        const match = clause.match(/^(<=|>=|<|>|=)?\s*(.+)$/);
        const bound = match && parseVersion(match[2]);
        if (!bound) return null;
        const order = compareVersions(version, bound);
        const operator = match[1] ?? '=';
        const holds = operator === '<' ? order < 0
            : operator === '<=' ? order <= 0
                : operator === '>' ? order > 0
                    : operator === '>=' ? order >= 0
                        : order === 0;
        if (!holds) return false;
    }
    return true;
};

export function findUnpatchedBunAdvisories(pinnedVersion, advisories) {
    const pinned = parseVersion(pinnedVersion);
    if (!pinned) throw new Error(`Unreadable pinned Bun version: ${pinnedVersion}`);
    const unpatched = [];
    for (const advisory of advisories) {
        if (advisory.withdrawn_at) continue;
        for (const vulnerability of advisory.vulnerabilities ?? []) {
            const inRange = vulnerability.vulnerable_version_range
                ? satisfiesRange(pinned, vulnerability.vulnerable_version_range)
                : null;
            const patched = parseVersion(vulnerability.patched_versions ?? '');
            const affected = inRange ?? (patched ? compareVersions(pinned, patched) < 0 : false);
            if (affected) {
                unpatched.push({ id: advisory.ghsa_id, severity: advisory.severity, summary: advisory.summary,
                    patched: vulnerability.patched_versions ?? null });
                break;
            }
        }
    }
    return unpatched;
}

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
    for (const advisory of unpatched) {
        console.error(`${advisory.id} (${advisory.severity}) affects Bun ${pinned}; fixed in ${advisory.patched}: ${advisory.summary}`);
    }
    console.error('Raise .bun-version and the oven/bun Docker base digests together.');
    process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
    main().catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
