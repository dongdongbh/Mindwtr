import { logInfo } from './logger';

export const acceptOlderSavedJournal = (): true => {
    logInfo('Save journal from an older version accepted', { scope: 'native-host', category: 'storage', force: true,
        context: { releaseCheck: 'v1.4.1/ios-save-journal-older-version', outcome: 'accepted' } });
    return true;
};
