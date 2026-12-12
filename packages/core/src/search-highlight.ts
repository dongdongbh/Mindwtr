import { normalizeSearchText, parseSearchQuery } from './search';
import { NFKC_STABLE_TEXT } from './search-nfkc-gate';

export interface SearchHighlightSegment {
    text: string;
    highlighted: boolean;
}

export type SearchHighlighter = (text: string) => SearchHighlightSegment[];

interface MatchRange {
    start: number;
    end: number;
}

const escapeRegExp = (value: string): string =>
    value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const getHighlightTerms = (query: string): string[] => {
    const parsed = parseSearchQuery(query);
    if (
        parsed.clauses.some((clause) =>
            clause.terms.some((term) => term.field !== null),
        )
    ) {
        return [];
    }

    const seen = new Set<string>();
    const terms: string[] = [];
    for (const clause of parsed.clauses) {
        for (const term of clause.terms) {
            const value = term.value.normalize('NFKC').trim();
            const normalized = normalizeSearchText(value);
            if (term.negated || value === '' || seen.has(normalized)) {
                continue;
            }
            seen.add(normalized);
            terms.push(value);
        }
    }
    return terms;
};

const findMatchRanges = (text: string, matchers: RegExp[]): MatchRange[] => {
    const ranges: MatchRange[] = [];
    for (const matcher of matchers) {
        const matches = text.matchAll(matcher);
        for (const match of matches) {
            if (match.index === undefined || !match[1]) continue;
            ranges.push({
                start: match.index,
                end: match.index + match[1].length,
            });
        }
    }
    return ranges;
};

const mergeMatchRanges = (ranges: MatchRange[]): MatchRange[] => {
    ranges.sort(
        (left, right) => left.start - right.start || right.end - left.end,
    );
    const merged: MatchRange[] = [];
    for (const range of ranges) {
        const previous = merged[merged.length - 1];
        if (previous && range.start <= previous.end) {
            previous.end = Math.max(previous.end, range.end);
        } else {
            merged.push({ ...range });
        }
    }
    return merged;
};

const findNormalizedMatchRanges = (text: string, matchers: RegExp[]): MatchRange[] => {
    if (NFKC_STABLE_TEXT.test(text)) return findMatchRanges(text, matchers);
    const normalized = text.normalize('NFKC');

    let pieced = '';
    const sources: MatchRange[] = [];
    for (const piece of text.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
        const part = piece[0].normalize('NFKC');
        const source = { start: piece.index ?? 0, end: (piece.index ?? 0) + piece[0].length };
        pieced += part;
        for (let index = 0; index < part.length; index += 1) sources.push(source);
    }
    if (pieced !== normalized) return findMatchRanges(text, matchers);

    return findMatchRanges(normalized, matchers).map((range) => ({
        start: sources[range.start].start,
        end: sources[range.end - 1].end,
    }));
};

export const createSearchHighlighter = (query: string): SearchHighlighter => {
    const terms = getHighlightTerms(query);
    const matchers = terms.map(
        (term) => new RegExp(`(?=(${escapeRegExp(term)}))`, 'giu'),
    );

    return (text: string) => {
        if (text === '') return [];
        const ranges = mergeMatchRanges(findNormalizedMatchRanges(text, matchers));
        if (ranges.length === 0) return [{ text, highlighted: false }];

        const segments: SearchHighlightSegment[] = [];
        let cursor = 0;
        for (const range of ranges) {
            if (range.start > cursor) {
                segments.push({
                    text: text.slice(cursor, range.start),
                    highlighted: false,
                });
            }
            segments.push({
                text: text.slice(range.start, range.end),
                highlighted: true,
            });
            cursor = range.end;
        }
        if (cursor < text.length) {
            segments.push({ text: text.slice(cursor), highlighted: false });
        }
        return segments;
    };
};
