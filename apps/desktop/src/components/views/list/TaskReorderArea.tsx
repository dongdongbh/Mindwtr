import { useMemo, useState, type ReactNode } from 'react';
import {
    DndContext,
    DragOverlay,
    KeyboardSensor,
    PointerSensor,
    closestCenter,
    useSensor,
    useSensors,
    type Announcements,
    type CollisionDetection,
    type DragEndEvent,
    type UniqueIdentifier,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { formatI18nTemplate, tFallback, type Task } from '@mindwtr/core';
import { useLanguage } from '../../../contexts/language-context';

export type TaskReorderGroup = { id?: string; tasks: readonly Task[] };

const GROUP_EDGE_TOLERANCE = 24;

export const getReorderRowId = (taskId: string, groupId?: string): string => (
    groupId === undefined ? taskId : `${groupId}:${taskId}`
);

export const createGroupCollision = (
    groupIndexByRowId: ReadonlyMap<string, number>,
    dropInsideGroupOnly: boolean,
): CollisionDetection => (args) => {
    const activeGroup = groupIndexByRowId.get(String(args.active.id));
    const droppableContainers = args.droppableContainers.filter(({ id }) => groupIndexByRowId.get(String(id)) === activeGroup);
    if (dropInsideGroupOnly && args.pointerCoordinates) {
        const rects = droppableContainers.flatMap(({ id }) => args.droppableRects.get(id) ?? []);
        const top = Math.min(...rects.map((rect) => rect.top)) - GROUP_EDGE_TOLERANCE;
        const bottom = Math.max(...rects.map((rect) => rect.bottom)) + GROUP_EDGE_TOLERANCE;
        if (args.pointerCoordinates.y < top || args.pointerCoordinates.y > bottom) return [];
    }
    return closestCenter({ ...args, droppableContainers });
};

type TaskReorderAreaProps = {
    groups: readonly TaskReorderGroup[];
    onReorder: (orderedTaskIds: string[], movedTaskId: string) => void;
    onDraggedRowChange?: (rowId: string | null) => void;
    showDragCard?: boolean;
    dropInsideGroupOnly?: boolean;
    children: ReactNode;
};

export function TaskReorderArea({
    groups,
    onReorder,
    onDraggedRowChange,
    showDragCard = true,
    dropInsideGroupOnly = false,
    children,
}: TaskReorderAreaProps) {
    const { t } = useLanguage();
    const sensors = useSensors(
        useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
    );
    const [draggedRowId, setDraggedRowId] = useState<string | null>(null);
    const rows = useMemo(() => new Map(groups.flatMap((group, groupIndex) => (
        group.tasks.map((task, index) => [getReorderRowId(task.id, group.id), { task, group, groupIndex, index }] as const)
    ))), [groups]);
    const rowIds = useMemo(() => [...rows.keys()], [rows]);
    const collisionDetection = useMemo(() => createGroupCollision(
        new Map([...rows].map(([rowId, { groupIndex }]) => [rowId, groupIndex])),
        dropInsideGroupOnly,
    ), [dropInsideGroupOnly, rows]);

    const changeDraggedRow = (rowId: string | null) => {
        setDraggedRowId(rowId);
        onDraggedRowChange?.(rowId);
    };
    const describePlace = (activeId: UniqueIdentifier, atId: UniqueIdentifier) => {
        const active = rows.get(String(activeId));
        const at = rows.get(String(atId));
        if (!active || !at) return undefined;
        return formatI18nTemplate(tFallback(t, 'focus.reorderPosition', '{{title}}. Position {{position}} of {{count}}'), {
            title: active.task.title,
            position: at.index + 1,
            count: at.group.tasks.length,
        });
    };
    const describeCancel = (activeId: UniqueIdentifier) => (
        [tFallback(t, 'common.cancel', 'Cancel'), describePlace(activeId, activeId)].filter(Boolean).join('. ')
    );
    const announcements: Announcements = {
        onDragStart: ({ active }) => describePlace(active.id, active.id),
        onDragOver: ({ active, over }) => (over ? describePlace(active.id, over.id) : undefined),
        onDragEnd: ({ active, over }) => (over ? describePlace(active.id, over.id) : describeCancel(active.id)),
        onDragCancel: ({ active }) => describeCancel(active.id),
    };
    const handleDragEnd = ({ active, over }: DragEndEvent) => {
        changeDraggedRow(null);
        const from = rows.get(String(active.id));
        const to = over ? rows.get(String(over.id)) : undefined;
        if (!from || !to || from.groupIndex !== to.groupIndex || from.index === to.index) return;
        onReorder(arrayMove(from.group.tasks.map((task) => task.id), from.index, to.index), from.task.id);
    };
    const draggedTask = draggedRowId === null ? undefined : rows.get(draggedRowId)?.task;

    return (
        <DndContext
            sensors={sensors}
            collisionDetection={collisionDetection}
            accessibility={{
                screenReaderInstructions: {
                    draggable: tFallback(t, 'timeline.reorderInstructions', 'Press Space to pick up a row, Up or Down to move within its group, Space to drop, or Escape to cancel.'),
                },
                announcements,
            }}
            onDragStart={({ active }) => changeDraggedRow(String(active.id))}
            onDragCancel={() => changeDraggedRow(null)}
            onDragEnd={handleDragEnd}
        >
            <SortableContext items={rowIds} strategy={verticalListSortingStrategy}>
                {children}
            </SortableContext>
            {showDragCard && (
                <DragOverlay dropAnimation={null}>
                    {draggedTask ? (
                        <div className="pointer-events-none max-w-[280px] truncate rounded-lg border border-border bg-card px-3 py-2 text-sm shadow-lg">
                            {draggedTask.title}
                        </div>
                    ) : null}
                </DragOverlay>
            )}
        </DndContext>
    );
}
