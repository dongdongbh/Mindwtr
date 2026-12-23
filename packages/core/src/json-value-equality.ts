
export const taskEditValuesEqual = (left: unknown, right: unknown): boolean => {
    const canonical = (value: unknown): unknown => {
        if (value == null) return null;
        if (Array.isArray(value)) return value.map(canonical);
        if (typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)
            .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([name, entry]) => [name, canonical(entry)]));
        return value;
    };
    return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
};

const REVISION_STAMP_FIELDS = new Set(['rev', 'revBy', 'createdAt', 'updatedAt']);

const storedContent = (row: object): Record<string, unknown> => Object.fromEntries(
    Object.entries(row).filter(([name, value]) => value != null && !REVISION_STAMP_FIELDS.has(name)),
);

export const isSameStoredContent = (left: object, right: object): boolean => (
    left === right || taskEditValuesEqual(storedContent(left), storedContent(right))
);

export const areSameStoredRows = (left: readonly object[] = [], right: readonly object[] = []): boolean => (
    left === right || (left.length === right.length && left.every((row, index) => isSameStoredContent(row, right[index])))
);
