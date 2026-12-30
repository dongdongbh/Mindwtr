import { getProjectAccentColor } from '@mindwtr/core';
import { Folder } from 'lucide-react';
import { DEFAULT_AREA_COLOR, einkSafeColor, tFallback, type Area, type Project } from '@mindwtr/core';

type Props = {
    project: Project;
    area?: Area;
    t: (key: string) => string;
    theme?: string;
    onOpen: (projectId: string) => void;
    onReactivate: (projectId: string) => void;

    onMoveToSection?: (projectId: string) => void;
};


export function DeferredProjectRow({ project, area, t, theme, onOpen, onReactivate, onMoveToSection }: Props) {
    return (
        <div className="flex w-full items-center justify-between gap-3 px-1 py-1.5">
            <button
                type="button"
                onClick={() => onOpen(project.id)}
                className="selectable-label flex min-h-7 min-w-0 flex-1 items-center gap-2 text-left hover:text-primary"
                aria-label={`${tFallback(t, 'projects.title', 'Project')}: ${project.title}`}
            >
                <Folder className="h-4 w-4 shrink-0" style={{ color: getProjectAccentColor(project, new Map(area ? [[area.id, area]] : []), theme) }} />
                <span title={project.title} className="truncate text-sm font-medium text-foreground">{project.title}</span>
                {area && (
                    <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: einkSafeColor(area.color || DEFAULT_AREA_COLOR, theme) }}
                        />
                        {area.name}
                    </span>
                )}
            </button>
            {onMoveToSection && (
                <button
                    type="button"
                    onClick={() => onMoveToSection(project.id)}
                    className="h-7 rounded-md border border-border px-2 text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                >
                    {tFallback(t, 'viewSections.moveToSection', 'Move to section…')}
                </button>
            )}
            <button
                type="button"
                onClick={() => onReactivate(project.id)}
                className="h-7 rounded-md border border-border px-2 text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground"
            >
                {t('projects.reactivate')}
            </button>
        </div>
    );
}
