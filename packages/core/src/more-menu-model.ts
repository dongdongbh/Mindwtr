


import { themeAccentDisplayColor } from './color-constants';
import { SETTINGS_MOBILE_QUICK_ACCESS_VIEW_VALUE_SET } from './settings-options';
import type { MobileQuickAccessView, SavedSearch } from './types';

type Translate = (key: string) => string;

const DEFAULT_MOBILE_QUICK_ACCESS_VIEW: MobileQuickAccessView = 'review';


export function resolveMobileQuickAccessView(value: unknown): MobileQuickAccessView {
    return SETTINGS_MOBILE_QUICK_ACCESS_VIEW_VALUE_SET.has(value as MobileQuickAccessView)
        ? value as MobileQuickAccessView
        : DEFAULT_MOBILE_QUICK_ACCESS_VIEW;
}

export type MoreMenuItem = {

    id: string;

    label: string;
    displayLabel: string;

    icon: string;
    iconColor: string;

    route: string;
};

export type MoreMenuModel = {
    quickAccessView: MobileQuickAccessView;

    utilities: MoreMenuItem[];

    savedSearchesTitle: string;
    savedSearches: MoreMenuItem[];

    primary: MoreMenuItem[];
};

const ICON_COLORS = {
    board: '#4F8CF7',
    review: '#22C55E',
    calendar: '#35B8B1',
    projects: '#10B981',
    contexts: '#8B5CF6',
    waiting: '#F2B705',
    someday: '#6366F1',
    reference: '#0EA5E9',
    history: '#22C55E',
    trash: '#EF4444',
    settings: '#64748B',
    saved: '#4F8CF7',
};

const QUICK_ACCESS_ROUTES: Record<MobileQuickAccessView, string> = {
    review: '/review',
    projects: '/projects-screen',
    calendar: '/calendar',
    contexts: '/contexts',
};


const compactSlashLabel = (label: string) => label.split('/')[0]?.trim() || label;

const item = (id: string, label: string, icon: string, iconColor: string, route: string, displayLabel = label): MoreMenuItem => ({
    id, label, displayLabel, icon, iconColor, route,
});

const ICON_CANONICAL_SLOTS: Record<keyof typeof ICON_COLORS, string> = {
    board: '#3b82f6',
    review: '#10b981',
    calendar: '#14b8a6',
    projects: '#10b981',
    contexts: '#8b5cf6',
    waiting: '#f59e0b',
    someday: '#6366f1',
    reference: '#06b6d4',
    history: '#10b981',
    trash: '#ef4444',
    settings: '#64748b',
    saved: '#3b82f6',
};

const OLED_ICON_COLORS: Record<keyof typeof ICON_COLORS, string> = {
    board: '#60A5FA',
    review: '#34D399',
    calendar: '#2DD4BF',
    projects: '#34D399',
    contexts: '#A78BFA',
    waiting: '#FBBF24',
    someday: '#818CF8',
    reference: '#38BDF8',
    history: '#34D399',
    trash: '#F87171',
    settings: '#9CA3AF',
    saved: '#60A5FA',
};

const resolveMoreMenuIconColor = (
    key: keyof typeof ICON_COLORS,
    themePreset?: string | null,
): string => {
    if (!themePreset || themePreset === 'default' || themePreset === 'light' || themePreset === 'dark') {
        return ICON_COLORS[key];
    }
    if (themePreset === 'eink') return '#000000';
    if (themePreset === 'oled') return OLED_ICON_COLORS[key];
    const mapped = themeAccentDisplayColor(ICON_CANONICAL_SLOTS[key], themePreset);
    return mapped === ICON_CANONICAL_SLOTS[key] ? ICON_COLORS[key] : mapped.toUpperCase();
};

export function buildMoreMenuModel(input: {

    quickAccessView: unknown;
    savedSearches: readonly SavedSearch[] | undefined;
    t: Translate;
    themePreset?: string | null;
}): MoreMenuModel {
    const { t, themePreset } = input;
    const iconColor = (key: keyof typeof ICON_COLORS) => resolveMoreMenuIconColor(key, themePreset);
    const quickAccessView = resolveMobileQuickAccessView(input.quickAccessView);
    const quickAccessItems: Record<MobileQuickAccessView, MoreMenuItem> = {
        review: item('review', t('nav.review'), 'clipboard.fill', iconColor('review'), QUICK_ACCESS_ROUTES.review),
        projects: item('projects', t('nav.projects'), 'folder.fill', iconColor('projects'), QUICK_ACCESS_ROUTES.projects),
        calendar: item('calendar', t('nav.calendar'), 'calendar', iconColor('calendar'), QUICK_ACCESS_ROUTES.calendar),
        contexts: item('contexts', t('nav.contexts'), 'circle', iconColor('contexts'), QUICK_ACCESS_ROUTES.contexts),
    };

    const quickAccessTile = (view: Exclude<MobileQuickAccessView, 'projects'>) => (
        quickAccessView === view ? quickAccessItems.projects : quickAccessItems[view]
    );
    return {
        quickAccessView,
        utilities: [
            item('trash', t('nav.trash'), 'trash.fill', iconColor('trash'), '/trash'),
            item('board', t('tab.board'), 'square.grid.2x2.fill', iconColor('board'), '/board'),
            item('history', t('nav.history'), 'clock.arrow.circlepath', iconColor('history'), '/history'),
            item('settings', t('nav.settings'), 'gearshape.fill', iconColor('settings'), '/settings'),
        ],
        savedSearchesTitle: t('search.savedSearches'),
        savedSearches: (input.savedSearches ?? []).map((search) => (
            item(search.id, search.name, 'tray.fill', iconColor('saved'), `/saved-search/${search.id}`)
        )),
        primary: [
            item('waiting', t('nav.waiting'), 'pause.circle.fill', iconColor('waiting'), '/waiting'),
            item('someday', t('nav.someday'), 'arrow.up.circle.fill', iconColor('someday'), '/someday', compactSlashLabel(t('nav.someday'))),
            quickAccessTile('review'),
            item('reference', t('nav.reference'), 'book.closed.fill', iconColor('reference'), '/reference'),
            quickAccessTile('contexts'),
            quickAccessTile('calendar'),
        ],
    };
}
