import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
    classifyExternalLink,
    externalLinkTypeForLog,
    NEVER_OPENED_LINK_TYPES,
    NEVER_OPENED_ON_DESKTOP_LINK_TYPES,
    type ExternalLinkDecision,
} from './external-link-policy';

type FixtureRow = {
    link: string;
    desktop: ExternalLinkDecision['action'];
    phone: ExternalLinkDecision['action'];
    href?: string;
};

const rows: FixtureRow[] = JSON.parse(readFileSync(new URL('./external-link-policy.fixture.json', import.meta.url), 'utf8'));

describe('external link policy', () => {
    it.each(rows.map((row) => [JSON.stringify(row.link).slice(0, 80), row] as const))('decides %s', (_name, row) => {
        for (const platform of ['desktop', 'phone'] as const) {
            const decision = classifyExternalLink(row.link, platform);
            expect(decision.action).toBe(row[platform]);
            if (decision.action === 'open' || (decision.action === 'ask' && row.href)) expect(decision.href).toBe(row.href ?? row.link);
        }
    });

    it('covers every type that is never opened', () => {
        const refusedOnDesktop = rows.filter((row) => row.desktop === 'refuse').map((row) => row.link.split(':')[0].toLowerCase());
        const refusedOnPhone = rows.filter((row) => row.phone === 'refuse').map((row) => row.link.split(':')[0].toLowerCase());
        expect(refusedOnPhone).toEqual(expect.arrayContaining([...NEVER_OPENED_LINK_TYPES]));
        expect(refusedOnDesktop).toEqual(expect.arrayContaining([...NEVER_OPENED_LINK_TYPES, ...NEVER_OPENED_ON_DESKTOP_LINK_TYPES]));
    });

    it.each(['http', 'https', 'mailto', 'tel', 'mid', 'obsidian', 'upnote', 'joplin', 'message', 'x-devonthink-item', 'ms-windows-store'])('never asks about %s, a type that opens without a question', (type) => {
        for (const rest of ['', ' ', '/', '//', '///', '//?', '//#', '//\\', 'a', '/a', '?a', '#a', '//a']) {
            for (const platform of ['desktop', 'phone'] as const) {
                expect(classifyExternalLink(`${type}:${rest}`, platform).action).not.toBe('ask');
            }
        }
    });

    it('names only types of its own lists in the log', () => {
        expect(['javascript', 'ssh', 'ms-secret-word', 'my-secret-word'].map(externalLinkTypeForLog)).toEqual(['javascript', 'ssh', 'ms-*', 'other']);
    });
});
