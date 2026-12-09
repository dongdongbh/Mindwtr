


import {
    type AppData,
    type AppTheme,
    type Language,
    computeTodayFocusTasks,
    resolveWidgetTaskSort,
    getTranslationsSync,
    isTaskActionable,
    isTaskVisibleInArea,
    getFocusSelection,
    resolveAreaFilterSelection,
    taskMatchesAreaFilterSelection,
    loadTranslations,
    resolveTaskSortByForFeatures,
    resolveThemeColorScheme,
    resolveThemeStatusPreset,
    THEME_PRESETS,
    type TaskSortBy,
} from '@mindwtr/core';

export const DESKTOP_WIDGET_MAX_ITEMS = 12;

export interface DesktopWidgetTaskItem {
    id: string;
    title: string;
    statusLabel: string;
}

export interface DesktopWidgetPalette {
    background: string;
    card: string;
    border: string;
    text: string;
    mutedText: string;
    accent: string;
    onAccent: string;
}

export interface DesktopWidgetPayload {
    headerTitle: string;
    subtitle: string;
    focusedCount: number;
    items: DesktopWidgetTaskItem[];
    emptyMessage: string;
    captureLabel: string;
    themeMode: string;
    palette: DesktopWidgetPalette;
}

const resolveTaskSort = (data: AppData): TaskSortBy => (

    resolveTaskSortByForFeatures(resolveWidgetTaskSort(data.settings?.taskSortBy), data.settings)
);

const LIGHT_PALETTE: DesktopWidgetPalette = {
    background: '#F8FAFC',
    card: '#FFFFFF',
    border: '#CBD5E1',
    text: '#0F172A',
    mutedText: '#475569',
    accent: '#2563EB',
    onAccent: '#FFFFFF',
};

const DARK_PALETTE: DesktopWidgetPalette = {
    background: '#111827',
    card: '#1F2937',
    border: '#374151',
    text: '#F9FAFB',
    mutedText: '#CBD5E1',
    accent: '#2563EB',
    onAccent: '#FFFFFF',
};


const resolveDesktopWidgetPalette = (themeMode: string | undefined, systemIsDark: boolean): DesktopWidgetPalette => {
    const scheme = systemIsDark ? 'dark' : 'light';
    const preset = resolveThemeStatusPreset((themeMode || 'system') as AppTheme, scheme);
    if (preset && Object.prototype.hasOwnProperty.call(THEME_PRESETS, preset)) {
        const colors = THEME_PRESETS[preset];
        return {
            background: colors.bg,
            card: colors.cardBg,
            border: colors.border,
            text: colors.text,
            mutedText: colors.secondaryText,
            accent: colors.tint,
            onAccent: colors.onTint,
        };
    }
    const isDark = resolveThemeColorScheme(
        (themeMode || 'system') as AppTheme,
        scheme,
    ) === 'dark';
    return isDark ? DARK_PALETTE : LIGHT_PALETTE;
};

const loadDesktopWidgetTranslations = (language: Language): Record<string, string> => {
    void loadTranslations(language);
    return getTranslationsSync(language);
};

export function buildLockedDesktopWidgetPayload(
    data: AppData,
    language: Language,
    systemIsDark: boolean,
): DesktopWidgetPayload {
    const tr = loadDesktopWidgetTranslations(language);
    const themeMode = typeof data.settings?.theme === 'string' ? data.settings.theme : 'system';
    const palette = resolveDesktopWidgetPalette(themeMode, systemIsDark);
    return {
        headerTitle: 'Mindwtr',
        subtitle: '',
        focusedCount: 0,
        items: [],
        emptyMessage: 'Unlock Mindwtr to view your focus list.',
        captureLabel: tr['widget.capture'] ?? 'Quick capture',
        themeMode,
        palette,
    };
}

export function buildDesktopWidgetPayload(data: AppData, language: Language, systemIsDark: boolean): DesktopWidgetPayload {
    const tr = loadDesktopWidgetTranslations(language);
    const tasks = data.tasks || [];
    const projects = data.projects || [];
    const projectById = new Map(projects.map((project) => [project.id, project]));
    const areas = (data.areas ?? []).filter((area) => !area.deletedAt);
    const areaById = new Map(areas.map((area) => [area.id, area]));
    const resolvedAreaFilter = resolveAreaFilterSelection(data.settings?.filters, areas);
    const now = new Date();
    const themeMode = typeof data.settings?.theme === 'string' ? data.settings.theme : 'system';
    const palette = resolveDesktopWidgetPalette(themeMode, systemIsDark);

    const activeTasks = tasks.filter((task) => {
        if (!isTaskActionable(task)) return false;
        return isTaskVisibleInArea(task, { projectById, areaById, resolvedAreaFilter });
    });
    const selection = getFocusSelection(tasks, activeTasks, now,
        (task) => taskMatchesAreaFilterSelection(task, resolvedAreaFilter, projectById, areaById));

    const widgetSort = resolveTaskSort(data);
    const { starredTasks, focusTasks } = computeTodayFocusTasks({
        activeTasks,
        projects,
        sections: data.sections || [],
        sortBy: widgetSort,
        now,
        focusIncludeStartDates: data.settings?.gtd?.focusIncludeStartDates,
    });
    const listSource = [...starredTasks, ...focusTasks];

    const items = listSource.slice(0, DESKTOP_WIDGET_MAX_ITEMS).map((task) => ({
        id: task.id,
        title: task.title,
        statusLabel: tr[`status.${task.status}`] || task.status,
    }));
    const hiddenTaskCount = Math.max(listSource.length - items.length, 0);

    const inboxCount = activeTasks.filter((task) => task.status === 'inbox').length;
    const subtitleParts = [`${tr['nav.inbox'] ?? 'Inbox'}: ${inboxCount}`];
    if (hiddenTaskCount > 0) {
        subtitleParts.push(`+${hiddenTaskCount} ${tr['common.more'] ?? 'More'}`);
    }

    return {
        headerTitle: tr['agenda.todaysFocus'] ?? 'Today',
        subtitle: subtitleParts.join(' · '),
        focusedCount: selection.globalCount,
        items,
        emptyMessage: tr['agenda.allClear'] ?? 'All clear',
        captureLabel: tr['widget.capture'] ?? 'Quick capture',
        themeMode,
        palette,
    };
}
