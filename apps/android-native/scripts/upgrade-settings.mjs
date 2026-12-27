import { isDeepStrictEqual } from 'node:util';

export const undoPlannedLoadMigrations = (before, after) => {
    const undone = structuredClone(after);
    if (before.migrations && !('aiProviderSplit' in before.migrations) && undone.migrations?.aiProviderSplit === 'unchanged') delete undone.migrations.aiProviderSplit;
    if (before.gtd?.taskEditor?.defaultsVersion === 5 && undone.gtd?.taskEditor?.defaultsVersion === 6) undone.gtd.taskEditor.defaultsVersion = 5;
    return undone;
};

export const sameUpgradedSettings = (before, after) => isDeepStrictEqual(before, undoPlannedLoadMigrations(before, after));
