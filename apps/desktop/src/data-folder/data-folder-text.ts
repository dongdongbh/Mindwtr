import { formatI18nTemplate } from '@mindwtr/core';
import type { Problem } from './start-screen';

const REASON_KEYS: Record<string, string> = {
    inUse: 'dataFolder.inUseText',
    sourceChanged: 'dataFolder.reasonSourceChanged',
    sourceDamaged: 'dataFolder.reasonSourceDamaged',
    sourceHasLink: 'dataFolder.reasonSourceHasLink',
    copyDiffers: 'dataFolder.reasonCopyDiffers',
    notAFolder: 'dataFolder.reasonNotAFolder',
    alreadyHasLibrary: 'dataFolder.reasonHasLibrary',
    notEmpty: 'dataFolder.reasonNotEmpty',
    ownFolder: 'dataFolder.reasonUnsuitable',
    unsupportedName: 'dataFolder.reasonUnsuitable',
    syncedOrNetwork: 'dataFolder.reasonSynced',
    inMemory: 'dataFolder.reasonInMemory',
    notWritable: 'dataFolder.reasonNotWritable',
    notEnoughSpace: 'dataFolder.reasonNotEnoughSpace',
    databaseDoesNotWork: 'dataFolder.reasonDatabase',
    notTheMissingFolder: 'dataFolder.reasonNotThatFolder',
    standardFolderHasLibrary: 'dataFolder.reasonStandardFolder',
    copyLocked: 'dataFolder.copyLocked',
    oldCopyNotConnected: 'dataFolder.reasonNotAFolder',
};

export function describeProblem(problem: Problem, t: (key: string) => string): string {
    if (REASON_KEYS[problem.reason]) {
        return formatI18nTemplate(t(REASON_KEYS[problem.reason]), { folder: `\u2066${problem.detail ?? ''}\u2069` });
    }
    return problem.detail
        ? formatI18nTemplate(t('dataFolder.reasonOther'), { message: problem.detail })
        : t('dataFolder.reasonUnknown');
}

const BYTE_UNITS = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const;

export function formatSize(bytes: number, language: string): string {
    const power = bytes < 1 ? 0 : Math.min(Math.floor(Math.log10(bytes) / 3), BYTE_UNITS.length - 1);
    return new Intl.NumberFormat(language, {
        style: 'unit',
        unit: BYTE_UNITS[power],
        maximumFractionDigits: power > 2 ? 1 : 0,
    }).format(bytes / 1000 ** power);
}
