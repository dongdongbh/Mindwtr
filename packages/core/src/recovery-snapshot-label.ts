import { formatPhoneShortDate } from './date';
import { parseRecoverySnapshotDate } from './recovery-snapshot-names';

export const formatRecoverySnapshotLabel = (fileName: string): string => {
    const date = parseRecoverySnapshotDate(fileName);
    return date ? formatPhoneShortDate(date, 'P p', fileName) : fileName;
};
