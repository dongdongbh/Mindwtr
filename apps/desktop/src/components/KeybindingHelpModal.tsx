import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import { QUICK_ADD_STATUS_COMMANDS, resolveFeatureFlags, useTaskStore } from '@mindwtr/core';
import { KeybindingStyle } from '../contexts/keybinding-context';
import { Dialog, DialogBody, DialogFooter, DialogHeader } from './ui/Dialog';
import { useAppLockStore } from '../lib/app-lock';
import { cn } from '../lib/utils';
import {
    type GlobalQuickAddShortcutSetting,
    formatGlobalQuickAddShortcutForDisplay,
} from '../lib/global-quick-add-shortcut';

interface KeybindingHelpModalProps {
    style: KeybindingStyle;
    onClose: () => void;
    currentView: string;
    quickAddShortcut: GlobalQuickAddShortcutSetting;
    t: (key: string) => string;
}

type HelpItem = {
    keys: string;
    labelKey: string;
    fallbackLabel?: string;
    alsoLabelKey?: string;
    alsoFallbackLabel?: string;
};

const ESCAPE_ITEM: HelpItem = {
    keys: 'Esc',
    labelKey: 'keybindings.list.cancelEdit',
    alsoLabelKey: 'keybindings.list.clearSelection',
    alsoFallbackLabel: 'Clear selection',
};

type HelpSection = {
    titleKey: string;
    items: HelpItem[];
    showsSyntax?: boolean;
};

function matchesQuery(terms: string[], label: string, keys: string): boolean {
    const haystack = `${label} ${keys}`.toLocaleLowerCase();
    return terms.every((term) => haystack.includes(term));
}

export function KeybindingHelpModal({
    style,
    onClose,
    currentView,
    quickAddShortcut,
    t,
}: KeybindingHelpModalProps) {
    const titleId = useId();
    const [query, setQuery] = useState('');
    const [highlightedIndex, setHighlightedIndex] = useState(0);
    const prioritiesEnabled = useTaskStore((state) => resolveFeatureFlags(state.settings).priorities);
    const timelineEnabled = useTaskStore((state) => resolveFeatureFlags(state.settings).timeline);
    const appLockEnabled = useAppLockStore((state) => state.enabled);
    const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);
    const primary = isMac ? 'Cmd' : 'Ctrl';
    const alt = isMac ? 'Option' : 'Alt';
    const quickAddShortcutDisplay = formatGlobalQuickAddShortcutForDisplay(quickAddShortcut, isMac, t);
    const moveKeys = (letter: string, arrow: string) => [
        ...(style === 'emacs' ? [] : [`Shift+${letter}`]),
        `${alt}+${arrow}`,
        ...(isMac ? [`Ctrl+Cmd+${arrow}`] : []),
    ].join(' / ');
    const moveItems: HelpItem[] = [
        { keys: moveKeys('K', '↑'), labelKey: 'keybindings.list.moveUp', fallbackLabel: 'Move task up' },
        { keys: moveKeys('J', '↓'), labelKey: 'keybindings.list.moveDown', fallbackLabel: 'Move task down' },
        { keys: style === 'emacs' ? 'Ctrl+O' : 'o', labelKey: 'keybindings.list.insertBelow', fallbackLabel: 'New task below' },
        ...(style === 'emacs' ? [] : [{ keys: 'O', labelKey: 'keybindings.list.insertAbove', fallbackLabel: 'New task above' }]),
    ];
    const sharedGlobal: HelpItem[] = [
        { keys: quickAddShortcutDisplay, labelKey: 'keybindings.globalQuickAdd', fallbackLabel: 'Global quick add' },
        { keys: 'a', labelKey: 'keybindings.inAppQuickAdd', fallbackLabel: 'In-app quick add' },
        { keys: isMac ? 'Cmd+Option+S' : 'Ctrl+Alt+S', labelKey: 'settings.syncNow', fallbackLabel: 'Sync now' },
        { keys: `${primary}+,`, labelKey: 'keybindings.openSettings' },
        { keys: `${primary}+F`, labelKey: 'keybindings.focusViewFilter', fallbackLabel: 'Filter this view' },
        { keys: `${primary}+Shift+N`, labelKey: 'projects.new', fallbackLabel: 'New project' },
        { keys: `${alt}+←`, labelKey: 'common.back' },
        { keys: `${alt}+→`, labelKey: 'keybindings.goForward', fallbackLabel: 'Forward' },
        { keys: `${primary}+B / ${primary}+\\`, labelKey: 'keybindings.toggleSidebar' },
        { keys: `${primary}+Shift+\\`, labelKey: 'keybindings.toggleFocusMode' },
        { keys: `${primary}+Shift+B`, labelKey: 'keybindings.toggleProjectsPanel' },
        { keys: `${primary}+Shift+D`, labelKey: 'keybindings.list.toggleDetails' },
        { keys: `${primary}+Shift+C`, labelKey: 'keybindings.list.toggleDensity' },
        { keys: `${primary}+Z`, labelKey: 'keybindings.undo', fallbackLabel: 'Undo last complete/delete' },
        { keys: `${primary}+Shift+Z`, labelKey: 'keybindings.redo', fallbackLabel: 'Redo' },
        { keys: 'F11', labelKey: 'keybindings.toggleFullscreen' },
        ...(appLockEnabled ? [{ keys: `${primary}+Shift+L`, labelKey: 'appLock.lockNow' }] : []),
    ];
    const vimGlobal: HelpItem[] = [
        ...sharedGlobal,
        { keys: '/', labelKey: 'keybindings.openSearch' },
        { keys: '?', labelKey: 'keybindings.openHelp' },
        { keys: 'h / ←', labelKey: 'keybindings.focusSidebar' },
        { keys: 'l / →', labelKey: 'keybindings.focusContent' },
        { keys: 'gi', labelKey: 'keybindings.goInbox' },
        { keys: 'gn', labelKey: 'keybindings.goNext' },
        { keys: 'gf', labelKey: 'keybindings.goAgenda' },
        { keys: 'gp', labelKey: 'keybindings.goProjects' },
        { keys: 'gc', labelKey: 'keybindings.goContexts' },
        { keys: 'gr', labelKey: 'keybindings.goReview' },
        { keys: 'gw', labelKey: 'keybindings.goWaiting' },
        { keys: 'gs', labelKey: 'keybindings.goSomeday' },
        { keys: 'ge', labelKey: 'keybindings.goReference' },
        { keys: 'gl', labelKey: 'keybindings.goCalendar' },
        { keys: 'gb', labelKey: 'keybindings.goBoard' },
        ...(timelineEnabled ? [{ keys: 'gt', labelKey: 'keybindings.goTimeline' }] : []),
        { keys: 'gd', labelKey: 'keybindings.goDone' },
        { keys: 'ga', labelKey: 'keybindings.goArchived' },
        { keys: 'gT', labelKey: 'keybindings.goTrash', fallbackLabel: 'Go to Trash' },
        { keys: 'gP', labelKey: 'keybindings.goTaskProject', fallbackLabel: "Go to the selected task's project" },
        { keys: 'g1-g9', labelKey: 'keybindings.openSavedSearch', fallbackLabel: 'Open saved search 1-9' },
        { keys: '1-9 / Shift+A 1-9', labelKey: 'keybindings.switchArea', fallbackLabel: 'Switch to Area 1-9' },
        { keys: '0 / Shift+A 0', labelKey: 'keybindings.clearAreaFilter', fallbackLabel: 'Clear area filter' },
    ];

    const vimList: HelpItem[] = [
        { keys: 'j / k / ↑ / ↓', labelKey: 'keybindings.list.nextPrev' },
        { keys: 'gg / G', labelKey: 'keybindings.list.firstLast' },
        { keys: 'Enter', labelKey: 'keybindings.list.open', fallbackLabel: 'Open selected task' },
        { keys: `e / ${primary}+Enter`, labelKey: 'keybindings.list.edit' },
        { keys: '.', labelKey: 'taskEdit.moreOptions' },
        { keys: `${primary}+Enter`, labelKey: 'keybindings.list.saveEdit' },
        ESCAPE_ITEM,
        { keys: 'x', labelKey: 'keybindings.list.toggleDone' },
        { keys: 'dd', labelKey: 'keybindings.list.delete' },
        { keys: 'yy', labelKey: 'keybindings.list.copyTitle' },
        { keys: 'yi', labelKey: 'keybindings.list.copyWithDescription' },
        { keys: 'u', labelKey: 'keybindings.undo', fallbackLabel: 'Undo last complete/delete' },
        { keys: 'Ctrl+R', labelKey: 'keybindings.redo', fallbackLabel: 'Redo' },
        { keys: 'si / sn / sw / ss / sd / sa / se', labelKey: 'keybindings.list.setStatus', fallbackLabel: 'Set status: Inbox / Next / Waiting / Someday / Done / Archived / Reference' },
        { keys: 'Insert', labelKey: 'keybindings.list.newTask', fallbackLabel: 'Focus add-task input' },
        { keys: 'za / zo / zc', labelKey: 'keybindings.list.foldSection', fallbackLabel: "Fold or unfold the selected task's section" },
        { keys: 'zR / zM', labelKey: 'keybindings.list.foldAll', fallbackLabel: 'Unfold or fold all sections' },
    ];

    const standardList: HelpItem[] = [
        { keys: 'j / k / ↑ / ↓', labelKey: 'keybindings.list.nextPrev' },
        { keys: 'gg / G', labelKey: 'keybindings.list.firstLast' },
        { keys: 'Enter', labelKey: 'keybindings.list.open', fallbackLabel: 'Open selected task' },
        { keys: `Shift+Enter / ${primary}+Enter`, labelKey: 'keybindings.list.edit' },
        { keys: 'e', labelKey: 'keybindings.list.toggleDone' },
        { keys: 'x', labelKey: 'keybindings.list.select', fallbackLabel: 'Select / deselect task' },
        { keys: 'F2', labelKey: 'task.renameTitle', fallbackLabel: 'Rename task' },
        { keys: '#', labelKey: 'keybindings.list.delete' },
        { keys: 'z', labelKey: 'keybindings.undo', fallbackLabel: 'Undo last complete/delete' },
        { keys: '.', labelKey: 'taskEdit.moreOptions' },
        { keys: `${primary}+Enter`, labelKey: 'keybindings.list.saveEdit' },
        ESCAPE_ITEM,
        { keys: 'si / sn / sw / ss / sd / sa / se', labelKey: 'keybindings.list.setStatus', fallbackLabel: 'Set status: Inbox / Next / Waiting / Someday / Done / Archived / Reference' },
        { keys: 'Insert', labelKey: 'keybindings.list.newTask', fallbackLabel: 'Focus add-task input' },
        { keys: '[ / ]', labelKey: 'keybindings.list.foldSection', fallbackLabel: "Fold or unfold the selected task's section" },
        { keys: '} / {', labelKey: 'keybindings.list.foldAll', fallbackLabel: 'Unfold or fold all sections' },
    ];

    const emacsGlobal: HelpItem[] = [
        ...sharedGlobal,
        { keys: 'Ctrl+S', labelKey: 'keybindings.openSearch' },
        { keys: 'Ctrl+H / Ctrl+?', labelKey: 'keybindings.openHelp' },
        { keys: 'Alt+I', labelKey: 'keybindings.goInbox' },
        { keys: 'Alt+N', labelKey: 'keybindings.goNext' },
        { keys: 'Alt+A', labelKey: 'keybindings.goAgenda' },
        { keys: 'Alt+P', labelKey: 'keybindings.goProjects' },
        { keys: 'Alt+C', labelKey: 'keybindings.goContexts' },
        { keys: 'Alt+R', labelKey: 'keybindings.goReview' },
        { keys: 'Alt+W', labelKey: 'keybindings.goWaiting' },
        { keys: 'Alt+S', labelKey: 'keybindings.goSomeday' },
        { keys: 'Alt+E', labelKey: 'keybindings.goReference' },
        { keys: 'Alt+L', labelKey: 'keybindings.goCalendar' },
        { keys: 'Alt+B', labelKey: 'keybindings.goBoard' },
        ...(timelineEnabled ? [{ keys: 'Alt+T', labelKey: 'keybindings.goTimeline' }] : []),
        { keys: 'Alt+D', labelKey: 'keybindings.goDone' },
        { keys: 'Alt+Shift+A', labelKey: 'keybindings.goArchived' },
        { keys: 'Alt+Shift+T', labelKey: 'keybindings.goTrash', fallbackLabel: 'Go to Trash' },
        { keys: 'Alt+Shift+P', labelKey: 'keybindings.goTaskProject', fallbackLabel: "Go to the selected task's project" },
        { keys: `${alt}+1-9`, labelKey: 'keybindings.openSavedSearch', fallbackLabel: 'Open saved search 1-9' },
        { keys: '1-9 / Shift+A 1-9', labelKey: 'keybindings.switchArea', fallbackLabel: 'Switch to Area 1-9' },
        { keys: '0 / Shift+A 0', labelKey: 'keybindings.clearAreaFilter', fallbackLabel: 'Clear area filter' },
    ];

    const emacsList: HelpItem[] = [
        { keys: 'Ctrl+N / Ctrl+P / ↑ / ↓', labelKey: 'keybindings.list.nextPrev' },
        { keys: 'Enter', labelKey: 'keybindings.list.open', fallbackLabel: 'Open selected task' },
        { keys: `Ctrl+E / ${primary}+Enter`, labelKey: 'keybindings.list.edit' },
        { keys: 'Ctrl+.', labelKey: 'taskEdit.moreOptions' },
        { keys: `${primary}+Enter`, labelKey: 'keybindings.list.saveEdit' },
        ESCAPE_ITEM,
        { keys: 'Ctrl+T', labelKey: 'keybindings.list.toggleDone' },
        { keys: 'Ctrl+D', labelKey: 'keybindings.list.delete' },
        { keys: 'si / sn / sw / ss / sd / sa / se', labelKey: 'keybindings.list.setStatus', fallbackLabel: 'Set status: Inbox / Next / Waiting / Someday / Done / Archived / Reference' },
        { keys: 'Insert', labelKey: 'keybindings.list.newTask', fallbackLabel: 'Focus add-task input' },
        { keys: '[ / ]', labelKey: 'keybindings.list.foldSection', fallbackLabel: "Fold or unfold the selected task's section" },
        { keys: '} / {', labelKey: 'keybindings.list.foldAll', fallbackLabel: 'Unfold or fold all sections' },
    ];


    const quickAddSyntax: HelpItem[] = [
        { keys: 'Shift+Enter', labelKey: 'quickAdd.addAnother' },
        { keys: `${primary}+Enter`, labelKey: 'quickAdd.saveAndEdit' },
        { keys: '/start:<when>', labelKey: 'taskEdit.startDateLabel' },
        { keys: '/due:<when>', labelKey: 'taskEdit.dueDateLabel' },
        { keys: '/review:<when>', labelKey: 'taskEdit.reviewDateLabel' },
        { keys: '/note:<text>', labelKey: 'taskEdit.descriptionLabel' },
        { keys: '/link:<url>', labelKey: 'attachments.addLink' },
        { keys: '/energy:<level>', labelKey: 'taskEdit.energyLevel' },


        ...(prioritiesEnabled
            ? [{ keys: '/priority:<level>', labelKey: 'taskEdit.priorityLabel' }]
            : []),
        { keys: QUICK_ADD_STATUS_COMMANDS.map((command) => `/${command}`).join(' '), labelKey: 'taskEdit.statusLabel' },
        { keys: '/*', labelKey: 'agenda.addToFocus', fallbackLabel: "Add to today's focus" },
        { keys: '/area:<name> or !Area', labelKey: 'taskEdit.areaLabel' },
        { keys: '@context', labelKey: 'taskEdit.contextsLabel' },
        { keys: '#tag', labelKey: 'taskEdit.tagsLabel' },
        { keys: '+Project', labelKey: 'taskEdit.projectLabel' },
        { keys: '%Person or %"Full Name"', labelKey: 'taskEdit.assignedTo' },
    ];

    const globalItems = style === 'emacs' ? emacsGlobal : vimGlobal;
    const listItems: HelpItem[] = [
        { keys: `${primary}+C`, labelKey: 'keybindings.list.copyTitle' },
        { keys: `${primary}+Click / Shift+Click`, labelKey: 'keybindings.list.select' },
        { keys: 'S', labelKey: 'agenda.addToFocus', fallbackLabel: "Add to today's focus" },
        { keys: 'Shift+↑ / Shift+↓', labelKey: 'keybindings.list.extendSelection', fallbackLabel: 'Extend selection' },
        { keys: `${primary}+A`, labelKey: 'keybindings.list.selectAll', fallbackLabel: 'Select all tasks' },
        ...(style === 'vim' ? [{ keys: 'V', labelKey: 'keybindings.list.visualSelect', fallbackLabel: 'Line selection; j / k / gg / G extend it' }] : []),
        ...(style === 'emacs' ? emacsList : style === 'standard' ? standardList : vimList),
        ...moveItems,
    ];
    const resolveLabel = (labelKey: string, fallbackLabel?: string) => {
        const translated = t(labelKey);
        if (translated !== labelKey) return translated;
        return fallbackLabel ?? translated;
    };
    const resolveItemLabel = (item: HelpItem) => {
        const label = resolveLabel(item.labelKey, item.fallbackLabel);
        return item.alsoLabelKey ? `${label} / ${resolveLabel(item.alsoLabelKey, item.alsoFallbackLabel)}` : label;
    };

    const sections: HelpSection[] = [
        { titleKey: 'keybindings.section.global', items: globalItems },
        { titleKey: 'keybindings.section.taskList', items: listItems },
        { titleKey: 'keybindings.section.quickAddSyntax', items: quickAddSyntax, showsSyntax: true },
    ];
    const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
    let matchCount = 0;
    const visibleSections = sections
        .map((section) => ({
            ...section,
            entries: section.items
                .map((item) => ({ item, label: resolveItemLabel(item) }))
                .filter(({ item, label }) => matchesQuery(terms, label, item.keys))
                .map((entry) => ({ ...entry, index: matchCount++ })),
        }))
        .filter((section) => section.entries.length > 0);
    const activeIndex = Math.min(highlightedIndex, matchCount - 1);
    const optionId = (index: number) => `${titleId}-option-${index}`;
    const listId = `${titleId}-list`;

    useEffect(() => {
        if (activeIndex < 0) return;
        document.getElementById(optionId(activeIndex))?.scrollIntoView?.({ block: 'nearest' });
    });

    const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (matchCount === 0) return;
            const step = event.key === 'ArrowDown' ? 1 : -1;
            setHighlightedIndex(Math.min(matchCount - 1, Math.max(0, activeIndex + step)));
            return;
        }
        if (event.key === '?' && query) event.stopPropagation();
    };

    return (
        <Dialog
            onClose={onClose}
            labelledBy={titleId}
            panelClassName="max-w-2xl mx-4 max-h-[80vh] bg-card rounded-lg border-border shadow-xl"
        >
            <DialogHeader className="p-6 border-b border-border space-y-4">
                <div className="flex items-center justify-between">
                    <div>
                        <h3 id={titleId} className="text-xl font-semibold">{t('keybindings.helpTitle')}</h3>
                        <p className="text-sm text-muted-foreground mt-1">
                            {t('keybindings.helpSubtitle')}
                        </p>
                    </div>
                    <div className="text-sm text-muted-foreground">
                        {t('keybindings.styleLabel')}: <span className="font-medium text-foreground">{t(`keybindings.style.${style}`)}</span>
                    </div>
                </div>
                <input
                    type="text"
                    autoFocus
                    value={query}
                    onChange={(event) => {
                        setQuery(event.target.value);
                        setHighlightedIndex(0);
                    }}
                    onKeyDown={handleSearchKeyDown}
                    placeholder={t('common.search')}
                    aria-label={t('common.search')}
                    role="combobox"
                    aria-expanded={matchCount > 0}
                    aria-controls={listId}
                    aria-autocomplete="list"
                    aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
                    className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                />
            </DialogHeader>

            <DialogBody className="p-6 flex-1 space-y-6">
                <div id={listId} role="listbox" aria-labelledby={titleId} className="space-y-6">
                    {visibleSections.map((section) => (
                        <div key={section.titleKey} role="group" aria-labelledby={`${titleId}-${section.titleKey}`}>
                            <h4 id={`${titleId}-${section.titleKey}`} className="font-medium mb-3">{t(section.titleKey)}</h4>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                {section.entries.map(({ item, label, index }) => (
                                    <div
                                        key={`${section.titleKey}-${index}`}
                                        id={optionId(index)}
                                        role="option"
                                        aria-selected={index === activeIndex}
                                        className={cn(
                                            'flex items-center justify-between gap-3 rounded-md px-3 py-2',
                                            index === activeIndex ? 'bg-primary/10 ring-1 ring-primary/40' : 'bg-muted/30',
                                        )}
                                    >
                                        <code className={cn('text-xs bg-muted px-2 py-0.5 rounded', section.showsSyntax && 'whitespace-nowrap overflow-x-auto')}>{item.keys}</code>
                                        <span className={cn('text-sm', section.showsSyntax && 'text-right shrink-0')}>{label}</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    ))}
                </div>
                {matchCount === 0 && (
                    <p className="text-sm text-muted-foreground">{t('common.noMatches')}</p>
                )}

                <p className="text-xs text-muted-foreground">
                    {t('nav.settings')}: {t('keybindings.styleLabel')} • {t('keybindings.style.standard')} / {t('keybindings.style.vim')} / {t('keybindings.style.emacs')} ({currentView})
                </p>
            </DialogBody>

            <DialogFooter className="p-4 border-t border-border flex justify-end">
                <button
                    type="button"
                    onClick={onClose}
                    className="px-4 py-2 rounded-md text-sm font-medium bg-muted hover:bg-muted/80 transition-colors"
                >
                    Esc
                </button>
            </DialogFooter>
        </Dialog>
    );
}
