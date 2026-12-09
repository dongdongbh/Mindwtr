import React from 'react';
import { View } from 'react-native';
import { ArrowRight, CalendarDays, Circle, FolderOpen, RotateCcw, Star, Trash2, type LucideIcon } from 'lucide-react-native';
import { formatI18nTemplate, tFallback, type TaskRowSwipeAction, type TaskRowSwipeActionId } from '@mindwtr/core';
import { useOptionalTheme } from '../../hooks/use-optional-theme';
import { useOptionalThemeColors } from '../../hooks/use-optional-theme-colors';
import type { ThemeColors } from '../../hooks/use-theme-colors';

import { AppPressable } from '../app-pressable';
import { CompactText } from '../compact-text';
import type { StatusPalette } from '../../hooks/use-status-colors';
import { styles } from './swipeable-task-item.styles';

const ICONS: Record<TaskRowSwipeActionId, LucideIcon> = {
    done: Circle,
    focus: Star,
    organize: FolderOpen,
    dates: CalendarDays,
    delete: Trash2,
    restore: RotateCcw,
    next: ArrowRight,
};

const hexLuminance = (hex: string): number => {
    const clean = hex.replace(/^#/, '');
    if (clean.length !== 6) return 0;
    const channel = (offset: number) => {
        const value = parseInt(clean.slice(offset, offset + 2), 16) / 255;
        return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
};

const colorFor = (id: TaskRowSwipeActionId, statusColors: StatusPalette, tc?: Partial<ThemeColors>): string => {
    switch (id) {
        case 'done': return statusColors.done.text;
        case 'focus': return tc?.warning ?? '#F59E0B';
        case 'organize': return statusColors.next.text;
        case 'dates': return statusColors.someday.text;
        case 'restore': return statusColors.inbox.text;
        case 'next': return statusColors.next.text;
        default: return tc?.danger ?? '#EF4444';
    }
};

type Props = {
    actions: TaskRowSwipeAction[];
    side: 'left' | 'right';

    showLabels: boolean;
    statusColors: StatusPalette;
    t: (key: string) => string;
    onAction: (action: TaskRowSwipeAction) => void;

    onLongPressDone?: () => void;
};


export function SwipeableTaskItemTray({ actions, side, showLabels, statusColors, t, onAction, onLongPressDone }: Props) {
    const theme = useOptionalTheme();
    const tc = useOptionalThemeColors();
    const isDark = theme?.isDark ?? false;
    const themePreset = theme?.themePreset;
    return (
        <View style={side === 'left' ? styles.swipeTrayLeft : styles.swipeTrayRight}>
            {actions.map((action) => {
                const Icon = ICONS[action.id];
                const onLongPress = action.id === 'done' ? onLongPressDone : undefined;
                const backgroundColor = colorFor(action.id, statusColors, tc);
                const foregroundColor = themePreset !== 'eink' && isDark && hexLuminance(backgroundColor) > 0.42
                    ? (tc?.onTint ?? '#0F172A')
                    : '#FFFFFF';
                return (
                    <AppPressable
                        key={action.id}
                        style={[styles.swipeTrayButton, { backgroundColor }]}
                        pressedColor="rgba(0, 0, 0, 0.18)"
                        onPress={() => onAction(action)}
                        onLongPress={onLongPress}
                        accessibilityHint={onLongPress
                            ? tFallback(t, 'task.completeBackdateHintMobile', 'Long-press to complete with a different time')
                            : undefined}
                        accessibilityLabel={action.id === 'delete'
                            ? tFallback(t, 'task.aria.delete', 'Delete task')
                            : formatI18nTemplate(tFallback(t, 'task.aria.action', '{action} action'), { action: action.label })}
                        accessibilityRole="button"
                    >
                        <Icon
                            size={20}
                            color={foregroundColor}
                            fill={action.id === 'focus' && action.focused ? foregroundColor : 'transparent'}
                        />
                        {showLabels ? (
                            <CompactText style={[styles.swipeActionText, { color: foregroundColor }]} numberOfLines={2} adjustsFontSizeToFit minimumFontScale={0.8}>
                                {action.label}
                            </CompactText>
                        ) : null}
                    </AppPressable>
                );
            })}
        </View>
    );
}
