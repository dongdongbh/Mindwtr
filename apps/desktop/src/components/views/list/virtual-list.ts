import { defaultRangeExtractor, type Range } from '@tanstack/react-virtual';




export const LIST_VIRTUALIZATION_THRESHOLD = 25;
export const LIST_VIRTUAL_ROW_ESTIMATE = 120;
export const LIST_VIRTUAL_HEADER_ESTIMATE = 42;

export const LIST_VIRTUAL_OVERSCAN_ROWS = Math.max(2, Math.ceil(600 / LIST_VIRTUAL_ROW_ESTIMATE));

export const keepRowMounted = (rowIndex: number) => (range: Range): number[] => {
    const rows = defaultRangeExtractor(range);
    return rows.includes(rowIndex) ? rows : [...rows, rowIndex].sort((left, right) => left - right);
};
