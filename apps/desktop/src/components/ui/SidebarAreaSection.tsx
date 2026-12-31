import { isAreaFilterSelectionActive } from '@mindwtr/core';
import { ChevronDown, X } from 'lucide-react';

import { describeAreaSelection, EMPTY_AREA_SELECTION, summarizeAreas, type AreaGroupSummary } from '../../lib/area-selection';
import { cn } from '../../lib/utils';
import { SidebarAreaRows, type SidebarAreaRowsProps } from './SidebarAreaRows';

const ROWS_ID = 'sidebar-section-areas';

interface SidebarAreaSectionProps extends Omit<SidebarAreaRowsProps, 'actionsAlwaysVisible'> {
    folded: boolean;
    onToggleFold: () => void;
}

function HeadingAreas({ summary, excluded = false }: { summary: AreaGroupSummary | null; excluded?: boolean }) {
    if (!summary) return null;
    return (
        <>
            <span className="shrink-0 text-muted-foreground">·</span>
            <span
                dir="auto"
                data-sidebar-areas-heading-name={excluded ? 'excluded' : 'included'}
                className={cn('min-w-0 max-w-max flex-1 truncate', excluded ? 'text-destructive line-through' : 'text-primary')}
            >
                {summary.firstName}
            </span>
            {summary.otherCount > 0 && (
                <span className={cn('shrink-0 [word-spacing:-0.15em]', excluded ? 'text-destructive' : 'text-primary')}>+ {summary.otherCount}</span>
            )}
        </>
    );
}

export function SidebarAreaSection({ folded, onToggleFold, ...rows }: SidebarAreaSectionProps) {
    const { options, selection, onChange, labels } = rows;
    const isActive = isAreaFilterSelectionActive(selection);
    const summary = describeAreaSelection(selection, options, labels);

    return (
        <div className="contents" data-sidebar-section>
            <div
                data-sidebar-areas-heading
                className={cn(
                    'mt-[calc(var(--section-gap)/2)] flex h-7 items-center rounded-md',
                    isActive && 'sticky bottom-0 top-0 z-10 bg-card',
                )}
            >
                <button
                    type="button"
                    onClick={onToggleFold}
                    aria-expanded={!folded}
                    aria-controls={ROWS_ID}
                    data-sidebar-section-toggle
                    title={isActive ? `${labels.areaFilter}: ${summary}` : undefined}
                    className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-md pl-2.5 text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/40"
                >
                    <ChevronDown
                        className={cn('h-3 w-3 shrink-0 opacity-70 transition-transform duration-150', folded && '-rotate-90')}
                        aria-hidden="true"
                    />
                    <span className="shrink-0">{labels.areas}</span>
                    {isActive && (
                        <>
                            <span className="flex min-w-0 flex-1 items-center gap-0.5 font-medium" aria-hidden="true">
                                <HeadingAreas summary={summarizeAreas(selection.included, options)} />
                                <HeadingAreas summary={summarizeAreas(selection.excluded, options)} excluded />
                            </span>
                            <span className="sr-only">{`${labels.areaFilter}: ${summary}`}</span>
                        </>
                    )}
                </button>
                {isActive && (
                    <button
                        type="button"
                        onClick={() => onChange(EMPTY_AREA_SELECTION)}
                        aria-label={labels.allAreas}
                        title={labels.allAreas}
                        className="mr-1.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                )}
            </div>
            <div id={ROWS_ID} role="group" aria-label={labels.areaFilter} hidden={folded} className={folded ? 'hidden' : undefined}>
                <SidebarAreaRows {...rows} />
            </div>
        </div>
    );
}
