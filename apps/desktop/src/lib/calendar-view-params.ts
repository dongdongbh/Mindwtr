import type { CalendarViewMode } from '@mindwtr/core';
import { format } from 'date-fns';

import { getWorkspaceCache } from './workspace-cache';


export const CALENDAR_VIEW_PARAM = 'calendarView';
export const CALENDAR_DATE_PARAM = 'calendarDate';
export const CALENDAR_MONTH_PARAM = 'calendarMonth';
export const CALENDAR_VIEW_MODE_STORAGE_KEY = 'mindwtr.calendar.viewMode';

export function readStoredCalendarViewMode(): CalendarViewMode | null {
    try {
        const stored = getWorkspaceCache()?.getItem(CALENDAR_VIEW_MODE_STORAGE_KEY);
        if (stored === 'month' || stored === 'day' || stored === 'week' || stored === 'schedule') {
            return stored;
        }
    } catch {
        return null;
    }
    return null;
}

export function writeStoredCalendarViewMode(viewMode: CalendarViewMode): void {
    try {
        getWorkspaceCache()?.setItem(CALENDAR_VIEW_MODE_STORAGE_KEY, viewMode);
    } catch {
        return;
    }
}


export function stageCalendarDropLanding(now: Date = new Date()): void {
    if (typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    const currentView = url.searchParams.get(CALENDAR_VIEW_PARAM) ?? readStoredCalendarViewMode();
    const landingView = currentView === 'schedule' ? 'week' : currentView;

    if (landingView) {
        url.searchParams.set(CALENDAR_VIEW_PARAM, landingView);
    }
    url.searchParams.set(CALENDAR_MONTH_PARAM, format(now, 'yyyy-MM'));


    if (landingView && landingView !== 'month') {
        url.searchParams.set(CALENDAR_DATE_PARAM, format(now, 'yyyy-MM-dd'));
    } else {
        url.searchParams.delete(CALENDAR_DATE_PARAM);
    }
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
}
