import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const { compactWidgetValuesDirectory } = require('../../mobile/plugins/android-widget-locales.js');

export const OS_STRINGS = JSON.parse(readFileSync(resolve(import.meta.dirname, 'os-strings.generated.json'), 'utf8'));

const escapeResource = (value) => value
    .replace(/\\/g, '\\\\')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '\\"')
    .replace(/'/g, '\\\'')
    .replace(/^([@?])/, '\\$1');

const fillAppName = (text, appName) => text.replaceAll('{{appName}}', appName);

const resourcesXml = (entries) => `<?xml version="1.0" encoding="utf-8"?>
<resources>
${entries.map(([name, value]) => `  <string name="${name}">${escapeResource(value)}</string>`).join('\n')}
</resources>
`;

const english = (name) => OS_STRINGS[name]?.en ?? (() => { throw new Error(`os-strings.generated.json has no ${name}`); })();


export function translatableEnglish(xml, names) {
    let result = xml;
    for (const name of names) {
        const pattern = new RegExp(`<string name="${name}" translatable="false">([^<]*)</string>`);
        const match = pattern.exec(result);
        if (!match) throw new Error(`RN's resources no longer define ${name} as an untranslated string`);
        if (match[1] !== escapeResource(english(name))) {
            throw new Error(`RN's ${name} reads "${match[1]}" but core's English is "${english(name)}"; update the core key`);
        }
        result = result.replace(pattern, `<string name="${name}">$1</string>`);
    }
    return result;
}


export const englishResourcesXml = (names, appName = 'Mindwtr') => resourcesXml(names.map((name) => [name, fillAppName(english(name), appName)]));


export function localizedResources(names, appName = 'Mindwtr') {
    const locales = new Set(names.flatMap((name) => Object.keys(OS_STRINGS[name] ?? {})).filter((locale) => locale !== 'en'));
    return new Map([...locales].sort().flatMap((locale) => {
        const entries = names.filter((name) => typeof OS_STRINGS[name]?.[locale] === 'string')
            .map((name) => [name, fillAppName(OS_STRINGS[name][locale], appName)]);
        return entries.length === 0 ? [] : [[compactWidgetValuesDirectory(locale), resourcesXml(entries)]];
    }));
}
