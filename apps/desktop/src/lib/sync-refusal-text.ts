import { getCloudRefusalText } from '@mindwtr/core';

export const isSyncFolderMissingError = (error: unknown): boolean => (
    String(error ?? '').includes('The sync folder cannot be found.')
);

export const getSyncRefusalText = (error: unknown, t: (key: string) => string): string | undefined => (
    isSyncFolderMissingError(error) ? t('settings.syncFolderMissing') : getCloudRefusalText(error, t)
);
