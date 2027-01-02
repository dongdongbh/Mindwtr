


import type { ProjectFlowMode, ProjectSequentialScope } from './types';

export const MINDWTR_CSV_COLUMNS = [
    'Title', 'Description', 'Status', 'Project', 'Section', 'Area', 'Contexts', 'Tags',
    'Assigned To', 'Priority', 'Energy', 'Start Date', 'Due Date', 'Review Date',
    'Completed At', 'Checklist', 'Location', 'Order', 'ID', 'Created At', 'Recurrence',
    'Cancelled At', 'Waiting Since', 'Project Flow Mode', 'Sequential Scope', 'Section Flow Mode',
] as const;

export type MindwtrCsvColumn = typeof MINDWTR_CSV_COLUMNS[number];

export const MINDWTR_CSV_TEXT_COLUMNS: ReadonlySet<string> = new Set<MindwtrCsvColumn>([
    'Title', 'Description', 'Project', 'Section', 'Area', 'Contexts', 'Tags',
    'Assigned To', 'Checklist', 'Location',
]);

const SPREADSHEET_FORMULA_START = /^'*[=+\-@\t\r]/u;
const GUARDED_SPREADSHEET_FORMULA_START = /^'+[=+\-@\t\r]/u;

const guardSpreadsheetFormula = (value: string): string => (
    SPREADSHEET_FORMULA_START.test(value) ? `'${value}` : value
);

const TOKEN_LIST_COLUMNS: ReadonlySet<string> = new Set<MindwtrCsvColumn>(['Contexts', 'Tags']);
const PLAIN_TOKEN_LIST = /^[\p{L}\p{N} _\-./,;:@#]*$/u;

export const guardMindwtrCsvCell = (column: MindwtrCsvColumn, value: string): string => {
    if (!MINDWTR_CSV_TEXT_COLUMNS.has(column)) return value;
    if (TOKEN_LIST_COLUMNS.has(column) && PLAIN_TOKEN_LIST.test(value)) return value;
    return guardSpreadsheetFormula(value);
};

export const unguardSpreadsheetFormula = (value: string): string => (
    GUARDED_SPREADSHEET_FORMULA_START.test(value) ? value.slice(1) : value
);

export const MINDWTR_CSV_KNOWN_COLUMNS: ReadonlySet<string> = new Set<string>(
    MINDWTR_CSV_COLUMNS.map((column) => column.toUpperCase()),
);


export const MINDWTR_CSV_PROJECT_FLOW_MODES: Record<ProjectFlowMode, string> = {
    parallel: 'parallel',
    sequential: 'sequential',
    perSection: 'per section',
};

export const MINDWTR_CSV_SEQUENTIAL_SCOPES: Record<ProjectSequentialScope, string> = {
    project: 'across sections',
    section: 'within sections',
};

export const MINDWTR_CSV_SECTION_FLOW_MODES = { parallel: 'parallel', sequential: 'sequential' } as const;

export const MINDWTR_CSV_FLUID_RECURRENCE_TOKEN = 'X-MINDWTR-STRATEGY=FLUID';
