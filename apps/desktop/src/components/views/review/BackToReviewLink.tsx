import { ChevronLeft } from 'lucide-react';
import { useUiStore } from '../../../store/ui-store';
import { dispatchNavigateEvent } from '../../../lib/navigation-events';
import { runAfterTaskEditExit } from '../../Task/task-edit-session';

export function BackToReviewLink({ projectId, label }: { projectId: string; label: string }) {
    const returnProjectId = useUiStore((state) => state.weeklyReviewReturn.projectId);
    if (returnProjectId !== projectId) return null;
    const backToReview = () => runAfterTaskEditExit(() => {
        useUiStore.getState().setWeeklyReviewReturn({ projectId: null, reopenRequested: true });
        dispatchNavigateEvent('review');
    });
    return (
        <button
            type="button"
            onClick={backToReview}
            className="mb-3 inline-flex items-center gap-1 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-muted/40 hover:text-foreground transition-colors"
        >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            {label}
        </button>
    );
}
