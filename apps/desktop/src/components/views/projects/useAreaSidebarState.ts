import { useMemo } from 'react';
import type { Area, AppData } from '@mindwtr/core';
import { AREA_FILTER_NONE, areaFilterSelectionToValue, isAreaFilterSelectionActive, resolveAreaFilterSelection, tFallback } from '@mindwtr/core';
import {
    toggleProjectAreaCollapse,
    type ProjectAreaSection,
    type CollapsedProjectAreas,
} from './project-area-collapse';

type UseAreaSidebarStateParams = {
    areas: Area[];
    settings?: AppData['settings'];
    t: (key: string) => string;
    setCollapsedAreas: React.Dispatch<React.SetStateAction<CollapsedProjectAreas>>;
};

export function useAreaSidebarState({
    areas,
    settings,
    t,
    setCollapsedAreas,
}: UseAreaSidebarStateParams) {
    const NO_AREA = AREA_FILTER_NONE;
    const selectedArea = useMemo(
        () => resolveAreaFilterSelection(settings?.filters, areas),
        [settings?.filters, areas],
    );

    const { sortedAreas, areaById } = useMemo(() => {
        const sorted = [...areas].sort((a, b) => a.order - b.order);
        return {
            sortedAreas: sorted,
            areaById: new Map(sorted.map((area) => [area.id, area])),
        };
    }, [areas]);

    const selectedAreaValue = areaFilterSelectionToValue(selectedArea);

    const areaFilterLabel = useMemo(() => {
        if (!isAreaFilterSelectionActive(selectedArea)) return null;
        const nameOf = (id: string) => (id === NO_AREA ? t('projects.noArea') : areaById.get(id)?.name || t('projects.noArea'));
        const included = selectedArea.included.map(nameOf).join(', ');
        const excluded = selectedArea.excluded.length > 0
            ? `${tFallback(t, 'filters.excluded', 'Excluded')}: ${selectedArea.excluded.map(nameOf).join(', ')}`
            : '';
        return [included, excluded].filter(Boolean).join(' · ');
    }, [selectedArea, areaById, NO_AREA, t]);

    const toggleAreaCollapse = (section: ProjectAreaSection, areaId: string) => {
        setCollapsedAreas((prev) => toggleProjectAreaCollapse(prev, section, areaId));
    };

    return {
        selectedArea,
        selectedAreaValue,
        sortedAreas,
        areaById,
        areaFilterLabel,
        toggleAreaCollapse,
    };
}
