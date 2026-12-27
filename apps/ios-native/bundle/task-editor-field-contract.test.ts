import { afterEach, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createNativeHostContract } from '../../../packages/core/src/native-host-contract';
import { flushPendingSave, resetForTests, setStorageAdapter, useTaskStore } from '../../../packages/core/src/store';
import { TASK_EDITOR_FIXED_FIELDS } from '../../../packages/core/src/task-editor-layout';
import type { AppData } from '../../../packages/core/src/types';

const swift = readFileSync(join(import.meta.dir, '../Sources/MindwtrNativeCore/CoreHost.swift'), 'utf8');

const between = (start: string, end: string) => {
    const from = swift.indexOf(start), to = swift.indexOf(end, from);
    expect(from >= 0 && to > from).toBe(true);
    return swift.slice(from, to);
};

const keySets = (source: string) => [...source.matchAll(/Set\(\w+\.keys\) == Set\(\[([^\]]*)\]\)/g)]
    .map((match) => [...match[1].matchAll(/"([^"]+)"/g)].map((name) => name[1]).sort().join(','));

const swiftStringSet = (name: string) => {
    const match = new RegExp(`static let ${name}: Set<String> = Set\\(\\[([^\\]]*)\\]\\)`).exec(swift);
    return match ? [...match[1].matchAll(/"([^"]+)"/g)].map((value) => value[1]).sort() : null;
};

const fieldOptions = async (gtd: Record<string, unknown>) => {
    await flushPendingSave(); resetForTests();
    const data: AppData = { tasks: [], projects: [], sections: [], areas: [], people: [], settings: { gtd } } as AppData;
    setStorageAdapter({ getData: async () => structuredClone(data), saveData: async () => undefined });
    useTaskStore.setState({ _allTasks: [], _allProjects: [], _allSections: [], _allAreas: [], _allPeople: [],
        settings: {}, error: null, persistenceFailure: null, isLoading: false, lastDataChangeAt: 0 } as never);
    await useTaskStore.getState().fetchData({ throwOnError: true });
    await flushPendingSave();
    const host = createNativeHostContract();
    expect(await host.activate({ writeSafetyReady: true })).toMatchObject({ ok: true });
    const result = await host.getGtdTaskEditorFieldOptions({});
    if (!result.ok) throw new Error(result.error.message);
    return result.value as unknown as Record<string, any>;
};

afterEach(() => resetForTests());

it("keeps native iOS's Task Editor field reader in step with core's payload and its fixed fields", async () => {
    const reader = between('if method == "gtdTaskEditorFieldOptions"', 'if method == "gtdTaskEditorOpenOptions"')
        + between('private static func validTaskEditorVisibility', 'private static func validTaskEditorOrderValue');
    const accepted = new Set(keySets(reader));
    const swiftFields = swiftStringSet('taskEditorFields');
    const swiftFixed = swiftStringSet('taskEditorFixedFields');
    expect(swiftFixed ?? []).toEqual([...TASK_EDITOR_FIXED_FIELDS].sort());
    for (const gtd of [{}, { taskEditor: { sections: { status: 'scheduling', project: 'details', area: 'organization', section: 'scheduling' } } }]) {
        const options = await fieldOptions(gtd);
        const objects: Record<string, any>[] = [options, options.taskEditor];
        const rows: Record<string, any>[] = [];
        for (const header of options.taskEditor.headerFields) {
            rows.push(header);
            objects.push(header, header.visibility);
        }
        for (const group of options.taskEditor.groups) {
            objects.push(group);
            for (const row of group.fields) {
                rows.push(row);
                objects.push(row, row.visibility, row.sheet, row.sheet.visible, row.sheet.order);
                const sections = row.sheet.sections;
                expect({ field: row.id, sections: sections === null }).toEqual({ field: row.id, sections: TASK_EDITOR_FIXED_FIELDS.includes(row.id) });
                if (sections) objects.push(sections, ...sections.options);
            }
        }
        for (const object of objects) expect({ keys: Object.keys(object).sort().join(','), accepted: accepted.has(Object.keys(object).sort().join(',')) })
            .toEqual({ keys: Object.keys(object).sort().join(','), accepted: true });
        expect(rows.map((row) => row.id).sort()).toEqual(swiftFields);
    }
});
