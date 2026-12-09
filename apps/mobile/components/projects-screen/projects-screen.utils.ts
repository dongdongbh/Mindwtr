import { type Project } from '@mindwtr/core';
export { normalizeProjectTag } from '@mindwtr/core';
export { formatProjectDate } from '@mindwtr/core';

export type ProjectStatusPalette = Record<Project['status'], { text: string; bg: string; border: string }>;


export function buildProjectStatusPalette(
    tc: {
        border: string;
        filterBg: string;
        secondaryText: string;
        tint: string;
        warning?: string;
    },
    statusColors?: {
        waiting?: { text: string; bg: string; border: string };
        someday?: { text: string; bg: string; border: string };
    },
): ProjectStatusPalette {
    const waitingText = statusColors?.waiting?.text ?? tc.warning ?? '#F59E0B';
    const somedayText = statusColors?.someday?.text ?? '#A855F7';
    return {
        active: { text: tc.tint, bg: `${tc.tint}22`, border: tc.tint },
        waiting: { text: waitingText, bg: `${waitingText}22`, border: waitingText },
        someday: { text: somedayText, bg: `${somedayText}22`, border: somedayText },
        archived: { text: tc.secondaryText, bg: tc.filterBg, border: tc.border },
    };
}

export { resolveAttachmentValidationMessage } from '@mindwtr/core';

export function buildProjectQuickCaptureReturnTo(projectId: string) {
    return `/projects-screen?projectId=${encodeURIComponent(projectId)}`;
}


export { getProjectQuickCaptureReturnToProjectId } from '@mindwtr/core/capture-modal-model';
