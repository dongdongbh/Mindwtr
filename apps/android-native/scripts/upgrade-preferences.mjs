const entries = (xml) => /^<\?xml[^>]*\?>\s*<map(?:\s*\/>|>([\s\S]*)<\/map>)\s*$/.exec(xml.trim())?.[1]?.trim() ?? null;
const isEmptyMap = (xml) => /^<\?xml[^>]*\?>\s*<map\s*(\/>|>\s*<\/map>)$/.test(xml.trim());

const holdsOnlyStrings = (xml, names) => {
    const body = entries(xml);
    if (body === null) return false;
    const found = [...body.matchAll(/<string name="([^"]*)">[^<]*<\/string>/g)].map(([, name]) => name);
    const other = body.replace(/<string name="[^"]*">[^<]*<\/string>/g, '').trim();
    return other === '' && found.length === names.length && names.every((name) => found.includes(name));
};

const PLANNED = {
    'shared_prefs/workspace-boot.xml': isEmptyMap,
    'shared_prefs/kvaesitso.xml': isEmptyMap,
    'shared_prefs/mindwtr_reminder_strings.xml': (xml) => holdsOnlyStrings(xml, ['channelName', 'actions']),
};

export const isPlannedPreferences = (path, read) => Object.hasOwn(PLANNED, path) && PLANNED[path](read(path));
