import { useEffect, useMemo, useRef } from 'react';

const DOUBLE_CLICK_WAIT_MS = 180;

export function useSingleClick() {
    const timerRef = useRef<number | null>(null);
    const click = useMemo(() => {
        const cancel = () => {
            if (timerRef.current !== null) window.clearTimeout(timerRef.current);
            timerRef.current = null;
        };
        const schedule = (action: () => void) => {
            cancel();
            timerRef.current = window.setTimeout(() => {
                timerRef.current = null;
                action();
            }, DOUBLE_CLICK_WAIT_MS);
        };
        return { cancel, schedule };
    }, []);
    useEffect(() => click.cancel, [click]);
    return click;
}
