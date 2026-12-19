import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const heldPositionalAction = /func\s+(\w+)\([^)]*\bIndexSet\b[^)]*\)[^{]*\{\s*if\s+heldWhileBusy\(/g;

export function heldPositionalTapSites(appDirectory) {
    const sites = [];
    for (const name of readdirSync(appDirectory).filter((entry) => entry.endsWith('.swift')).sort()) {
        const text = readFileSync(resolve(appDirectory, name), 'utf8');
        for (const match of text.matchAll(heldPositionalAction)) {
            sites.push(`${name}:${text.slice(0, match.index).split('\n').length}: ${match[1]} holds a row position while busy; a replay after a refresh moves another row, so drop it or hold row IDs`);
        }
    }
    return sites;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const sites = heldPositionalTapSites(resolve(dirname(fileURLToPath(import.meta.url)), '../App'));
    if (sites.length) { console.error(sites.join('\n')); process.exit(1); }
    console.log('No iOS held tap replays a row position');
}
