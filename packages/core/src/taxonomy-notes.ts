import { normalizeTaxonomyToken, type TaxonomyCatalogKind } from './taxonomy-catalog';
import type { AppSettings } from './types';

type Notes = NonNullable<AppSettings['taxonomyNotes']>;

function combine(a: string, b: string): string {
    const boundary = '\n\n';
    const contains = (text: string, note: string) => (boundary + text + boundary).includes(boundary + note + boundary);
    if (!a || contains(b, a)) return b;
    if (!b || contains(a, b)) return a;
    return [a, b].sort().join(boundary);
}

export function mergeTaxonomyNotes(left?: Notes, right?: Notes): Notes {
    const result: Notes = {};
    for (const notes of [left, right]) {
        for (const [key, row] of Object.entries(notes ?? {})) {
            if (!/^[@#]/.test(key) || typeof row?.text !== 'string' || !Number.isSafeInteger(row.rev) || row.rev < 1) continue;
            const previous = result[key];
            if (!previous || row.rev > previous.rev) result[key] = row;
            else if (previous.rev === row.rev && previous.text !== row.text) {
                result[key] = { rev: row.rev, text: combine(previous.text, row.text) };
            }
        }
    }
    return result;
}

export function setTaxonomyNote(notes: Notes | undefined, token: string, text: string): Notes {
    const key = token.toLowerCase();
    const rev = (notes?.[key]?.rev ?? 0) + 1;
    if (!Number.isSafeInteger(rev)) throw new Error('Invalid note revision');
    return { ...notes, [key]: { text: text.trim(), rev } };
}

export function moveTaxonomyNote(settings: AppSettings, kind: TaxonomyCatalogKind, from: string, to: string | null): AppSettings {
    const key = normalizeTaxonomyToken(kind, from).toLowerCase();
    const target = to && normalizeTaxonomyToken(kind, to).toLowerCase();
    const text = settings.taxonomyNotes?.[key]?.text;
    if (!text || key === target) return settings;
    let notes = setTaxonomyNote(settings.taxonomyNotes, key, '');
    if (target) {
        const other = notes[target]?.text;
        notes = setTaxonomyNote(notes, target, other && other !== text ? combine(other, text) : text);
    }
    return { ...settings, taxonomyNotes: notes };
}
