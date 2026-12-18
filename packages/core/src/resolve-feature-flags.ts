import type { AppSettings } from './types';

export type ResolvedFeatureFlags = {
    priorities: boolean;
    timeEstimates: boolean;
    pomodoro: boolean;
    timeline: boolean;
    matrix: boolean;
};


export function resolveFeatureFlags(
    settings: { features?: AppSettings['features'] } | null | undefined,
): ResolvedFeatureFlags {
    const priorities = settings?.features?.priorities !== false;
    return {
        priorities,
        timeEstimates: settings?.features?.timeEstimates !== false,
        pomodoro: settings?.features?.pomodoro === true,
        timeline: settings?.features?.timeline === true,
        matrix: priorities && settings?.features?.matrix === true,
    };
}
