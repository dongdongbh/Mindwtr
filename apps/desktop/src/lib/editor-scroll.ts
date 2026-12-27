const SETTLE_STEPS_MS = [0, 60, 150, 300, 600, 1000];

const findScroller = (element: HTMLElement): HTMLElement | null => {
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        if (/(auto|scroll)/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight) return parent;
    }
    return null;
};

const scrollEditorToTop = (row: HTMLElement): void => {
    const scroller = findScroller(row);
    if (!scroller) return;
    const view = scroller.getBoundingClientRect();
    const stickyToolbar = scroller.querySelector<HTMLElement>('[data-project-task-toolbar]');
    const visibleTop = view.top + (stickyToolbar?.offsetHeight ?? 0);
    const editor = row.getBoundingClientRect();
    const isFullyVisible = editor.top >= visibleTop - 1 && editor.bottom <= view.bottom + 1;
    if (!isFullyVisible) scroller.scrollTop += editor.top - visibleTop;
};

export function keepOpenedEditorInView(row: HTMLElement): () => void {
    const timers = SETTLE_STEPS_MS.map((delay) => window.setTimeout(() => scrollEditorToTop(row), delay));
    const stop = () => {
        timers.forEach((timer) => window.clearTimeout(timer));
        document.removeEventListener('wheel', stop, true);
        document.removeEventListener('pointerdown', stop, true);
        document.removeEventListener('keydown', stopOnNavigationKey, true);
    };
    const stopOnNavigationKey = (event: KeyboardEvent) => {
        if (/^(Tab|Page|Arrow)/.test(event.key)) stop();
    };
    document.addEventListener('wheel', stop, true);
    document.addEventListener('pointerdown', stop, true);
    document.addEventListener('keydown', stopOnNavigationKey, true);
    scrollEditorToTop(row);
    return stop;
}
