import { writeFileSync } from 'node:fs';

const MARK = /\p{M}/u;
const PUNCTUATION_OR_SPACE = /[\p{P}\p{Z}]/u;
const HANGUL_VOWEL_AND_FINAL_JAMO: readonly [number, number] = [0x1160, 0x11ff];

const isUnstable = (codePoint: number): boolean => {
    if (codePoint >= HANGUL_VOWEL_AND_FINAL_JAMO[0] && codePoint <= HANGUL_VOWEL_AND_FINAL_JAMO[1]) return true;
    const character = String.fromCodePoint(codePoint);
    return character.normalize('NFKC') !== character && !MARK.test(character) && !PUNCTUATION_OR_SPACE.test(character);
};

const escapeCodePoint = (codePoint: number): string => (codePoint <= 0xffff
    ? `\\u${codePoint.toString(16).toUpperCase().padStart(4, '0')}`
    : `\\u{${codePoint.toString(16).toUpperCase()}}`);

const ranges: [number, number][] = [];
for (let codePoint = 0; codePoint <= 0x10ffff; codePoint += 1) {
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
    if (!isUnstable(codePoint)) continue;
    const last = ranges[ranges.length - 1];
    if (last && last[1] === codePoint - 1) last[1] = codePoint;
    else ranges.push([codePoint, codePoint]);
}

const characterClass = ranges.map(([start, end]) => {
    if (start === end) return escapeCodePoint(start);
    if (end === start + 1) return `${escapeCodePoint(start)}${escapeCodePoint(end)}`;
    return `${escapeCodePoint(start)}-${escapeCodePoint(end)}`;
}).join('');

const output = new URL('../packages/core/src/search-nfkc-gate.ts', import.meta.url);
writeFileSync(output, `export const NFKC_STABLE_TEXT = /^[^\\p{M}${characterClass}]*$/u;\n`);
