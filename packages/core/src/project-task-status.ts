import type { AppSettings, DefaultProjectTaskStatus } from './types';

export const resolveNewProjectTaskStatus = (settings: Pick<AppSettings, 'gtd'>): DefaultProjectTaskStatus => (
    settings.gtd?.defaultProjectTaskStatus === 'someday' ? 'someday' : 'next'
);
