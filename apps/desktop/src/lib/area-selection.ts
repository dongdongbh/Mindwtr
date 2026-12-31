import { AREA_FILTER_NONE, isAreaFilterSelectionActive, type Area, type AreaFilterSelection } from '@mindwtr/core';

export interface AreaFilterLabels {
    areas: string;
    areaFilter: string;
    allAreas: string;
    noArea: string;
    excluded: string;
    addToFilter: string;
    exclude: string;
    more: string;
}

export interface AreaOption {
    id: string;
    label: string;
    title: string;
    color?: string;
    icon?: string;
}

const NUMBER_KEY_COUNT = 9;
const MAX_AREAS_OPEN_BY_DEFAULT = 5;
export const AREAS_SECTION_KEY = 'areas';
const AREAS_SECTION_OPEN_KEY = 'areas:open';

const without = (ids: string[], id: string): string[] => ids.filter((entry) => entry !== id);

export const EMPTY_AREA_SELECTION: AreaFilterSelection = { included: [], excluded: [] };

export function selectOnlyArea(selection: AreaFilterSelection, id: string): AreaFilterSelection {
    const isOnlySelectedArea = selection.included.length === 1 && selection.included[0] === id;
    return isOnlySelectedArea ? EMPTY_AREA_SELECTION : { included: [id], excluded: [] };
}

export function toggleAreaInFilter(selection: AreaFilterSelection, id: string): AreaFilterSelection {
    return selection.included.includes(id)
        ? { included: without(selection.included, id), excluded: selection.excluded }
        : { included: [...selection.included, id], excluded: without(selection.excluded, id) };
}

export function toggleAreaExclusion(selection: AreaFilterSelection, id: string): AreaFilterSelection {
    return selection.excluded.includes(id)
        ? { included: selection.included, excluded: without(selection.excluded, id) }
        : { included: without(selection.included, id), excluded: [...selection.excluded, id] };
}

export function buildAreaOptions(sortedAreas: readonly Area[], noAreaLabel: string): AreaOption[] {
    return [
        ...sortedAreas.map((area, index) => ({
            id: area.id,
            label: area.name,
            title: index < NUMBER_KEY_COUNT ? `${area.name} (${index + 1})` : area.name,
            color: area.color,
            icon: area.icon,
        })),
        { id: AREA_FILTER_NONE, label: noAreaLabel, title: noAreaLabel },
    ];
}

export interface AreaGroupSummary {
    firstName: string;
    otherCount: number;
}

const nameOfArea = (id: string, options: readonly AreaOption[]): string =>
    options.find((option) => option.id === id)?.label ?? '';

export function summarizeAreas(ids: readonly string[], options: readonly AreaOption[]): AreaGroupSummary | null {
    return ids.length > 0 ? { firstName: nameOfArea(ids[0], options), otherCount: ids.length - 1 } : null;
}

export function describeAreaSelection(
    selection: AreaFilterSelection,
    options: readonly AreaOption[],
    labels: AreaFilterLabels,
): string {
    if (!isAreaFilterSelectionActive(selection)) return labels.allAreas;
    const namesOf = (ids: string[]) => ids.map((id) => nameOfArea(id, options)).join(', ');
    return [
        namesOf(selection.included),
        selection.excluded.length > 0 ? `${labels.excluded}: ${namesOf(selection.excluded)}` : '',
    ].filter(Boolean).join(' · ');
}

export function isAreasSectionFolded(storedKeys: ReadonlySet<string>, areaCount: number): boolean {
    if (storedKeys.has(AREAS_SECTION_KEY)) return true;
    return !storedKeys.has(AREAS_SECTION_OPEN_KEY) && areaCount > MAX_AREAS_OPEN_BY_DEFAULT;
}

export function storeAreasSectionFold(storedKeys: ReadonlySet<string>, folded: boolean): Set<string> {
    const next = new Set(storedKeys);
    next.delete(folded ? AREAS_SECTION_OPEN_KEY : AREAS_SECTION_KEY);
    next.add(folded ? AREAS_SECTION_KEY : AREAS_SECTION_OPEN_KEY);
    return next;
}
