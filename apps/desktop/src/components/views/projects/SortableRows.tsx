import { type Project, type ProjectSequenceTaskCue, type RangeSelectionOptions, type Task } from '@mindwtr/core';
import { useDraggable } from '@dnd-kit/core';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical } from 'lucide-react';
import { TaskItem } from '../../TaskItem';
import type { ProjectAreaSection } from './project-area-collapse';

export function SortableProjectRow({
    projectId,
    section,
    dragLabel,
    children,
}: {
    projectId: string;
    section: ProjectAreaSection;
    dragLabel: string;
    children: (props: { handle: React.ReactNode; isDragging: boolean; isTaskOver: boolean }) => React.ReactNode;
}) {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging, isOver, active } = useSortable({
        id: projectId,
        data: { type: 'project', section },
    });
    const isTaskOver = isOver
        && (active?.data.current as { type?: string } | undefined)?.type === 'task'
        && section !== 'archived';
    const style = {
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.65 : 1,
    };

    const handle = (
        <button
            type="button"
            {...attributes}
            {...listeners}
            aria-label={dragLabel}
            data-project-selection-ignore="true"
            onClick={(event) => event.stopPropagation()}
            className="flex h-8 w-8 items-center justify-center rounded-md border border-transparent text-muted-foreground/80 transition-colors hover:border-border/70 hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            title={dragLabel}
        >
            <GripVertical className="w-3 h-3" />
        </button>
    );

    return (
        <div ref={setNodeRef} style={style}>
            {children({ handle, isDragging, isTaskOver: Boolean(isTaskOver) })}
        </div>
    );
}


function getSequenceCuePresentation(
    sequenceCue: ProjectSequenceTaskCue | undefined,
    availableSequenceLabel: string,
    laterSequenceLabel: string,
): { taskContainerClassName: string; title?: string } {
    if (sequenceCue === 'available') {
        return {
            taskContainerClassName: 'flex-1 min-w-0 -mx-2 -my-1 rounded-lg border border-primary/20 bg-primary/[0.04] px-2 py-1',
            title: availableSequenceLabel,
        };
    }
    if (sequenceCue === 'later') {
        return {
            taskContainerClassName: 'flex-1 min-w-0 opacity-60 transition-opacity hover:opacity-100 focus-within:opacity-100',
            title: laterSequenceLabel,
        };
    }
    return { taskContainerClassName: 'flex-1 min-w-0' };
}


const NARROW_TASK_ITEM_PROPS = {
    actionsOverlay: true,
    showStatusSelect: false,
} as const;

export function SortableProjectTaskRow({
    task,
    project,
    onToggleSelect,
    sequenceCue,
    availableSequenceLabel,
    laterSequenceLabel,
    dragLabel,
    narrow,
    interactionDisabled = false,
}: {
    task: Task;
    project: Project;
    onToggleSelect?: (options?: RangeSelectionOptions) => void;
    sequenceCue?: ProjectSequenceTaskCue;
    availableSequenceLabel: string;
    laterSequenceLabel: string;
    dragLabel: string;
    narrow?: boolean;
    interactionDisabled?: boolean;
}) {
    const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
        id: task.id,
        data: { type: 'task', sortable: true },
        disabled: interactionDisabled,
    });
    const style = {
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.45 : 1,
    };

    const { taskContainerClassName, title } = getSequenceCuePresentation(
        sequenceCue,
        availableSequenceLabel,
        laterSequenceLabel,
    );

    return (
        <div ref={setNodeRef} style={style} className="flex items-start gap-2">
            <div
                className={taskContainerClassName}
                title={title}
            >
                <TaskItem
                    task={task}
                    project={project}
                    onToggleSelect={onToggleSelect}
                    enableDoubleClickEdit
                    showProjectBadgeInActions={false}
                    showProjectBadgeInMetadata={false}
                    interactionDisabled={interactionDisabled}
                    {...(narrow ? NARROW_TASK_ITEM_PROPS : {})}
                    dragHandle={interactionDisabled ? undefined : (
                        <button
                            type="button"
                            {...attributes}
                            {...listeners}
                            onClick={(event) => event.stopPropagation()}
                            className="h-6 w-6 rounded-md border border-transparent text-muted-foreground/80 hover:text-foreground hover:bg-muted/70 hover:border-border/70 flex items-center justify-center transition-colors"
                            title={dragLabel}
                            aria-label={dragLabel}
                        >
                            <GripVertical className="w-3 h-3" />
                        </button>
                    )}
                />
            </div>
        </div>
    );
}


export function DraggableProjectTaskRow({
    task,
    project,
    onToggleSelect,
    sequenceCue,
    availableSequenceLabel,
    laterSequenceLabel,
    dragLabel,
    narrow,
    interactionDisabled = false,
}: {
    task: Task;
    project: Project;
    onToggleSelect?: (options?: RangeSelectionOptions) => void;
    sequenceCue?: ProjectSequenceTaskCue;
    availableSequenceLabel: string;
    laterSequenceLabel: string;
    dragLabel: string;
    narrow?: boolean;
    interactionDisabled?: boolean;
}) {
    const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
        id: task.id,
        data: { type: 'task', sortable: false },
        disabled: interactionDisabled,
    });
    const { taskContainerClassName, title } = getSequenceCuePresentation(
        sequenceCue,
        availableSequenceLabel,
        laterSequenceLabel,
    );

    return (
        <div ref={setNodeRef} style={{ opacity: isDragging ? 0.45 : 1 }} className="flex items-start gap-2">
            <div
                className={taskContainerClassName}
                title={title}
            >
                <TaskItem
                    task={task}
                    project={project}
                    onToggleSelect={onToggleSelect}
                    enableDoubleClickEdit
                    showProjectBadgeInActions={false}
                    showProjectBadgeInMetadata={false}
                    interactionDisabled={interactionDisabled}
                    {...(narrow ? NARROW_TASK_ITEM_PROPS : {})}
                    dragHandle={interactionDisabled ? undefined : (
                        <button
                            type="button"
                            {...attributes}
                            {...listeners}
                            onClick={(event) => event.stopPropagation()}
                            className="h-6 w-6 rounded-md border border-transparent text-muted-foreground/80 hover:text-foreground hover:bg-muted/70 hover:border-border/70 flex items-center justify-center transition-colors"
                            title={dragLabel}
                            aria-label={dragLabel}
                        >
                            <GripVertical className="w-3 h-3" />
                        </button>
                    )}
                />
            </div>
        </div>
    );
}
