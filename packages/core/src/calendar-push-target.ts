export type PushTargetCandidate = { id: string; usable: boolean };

export type SelectedPushTargetVerdict = 'use' | 'fall-back' | 'stop';

export type PushTargetPorts<T extends PushTargetCandidate> = {
    getSelectedId: () => Promise<string | null>;
    clearSelectedId: () => Promise<void>;
    listTargets: () => Promise<readonly T[]>;
    ensureManaged: () => Promise<string | null>;
    admitSelected?: (targets: readonly T[], selectedId: string) => Promise<SelectedPushTargetVerdict>;
    onUnavailable: (selectedId: string) => void;
    onListUnreadable: (error: unknown) => 'skip-run' | 'use-managed';
};

export type ResolvedPushTarget<T extends PushTargetCandidate> =
    | { id: string; source: 'selected'; candidate: T }
    | { id: string; source: 'managed' };

export async function resolvePushTarget<T extends PushTargetCandidate>(
    ports: PushTargetPorts<T>,
): Promise<ResolvedPushTarget<T> | null> {
    const selectedId = await ports.getSelectedId();
    if (selectedId) {
        let targets: readonly T[] | null;
        try {
            targets = await ports.listTargets();
        } catch (error) {
            if (ports.onListUnreadable(error) === 'skip-run') return null;
            targets = null;
        }
        if (targets) {
            const verdict = ports.admitSelected ? await ports.admitSelected(targets, selectedId) : 'use';
            if (verdict === 'stop') return null;
            const candidate = targets.find((target) => target.id === selectedId);
            if (verdict === 'use' && candidate?.usable) return { id: selectedId, source: 'selected', candidate };
            await ports.clearSelectedId();
            ports.onUnavailable(selectedId);
        }
    }
    const managedId = await ports.ensureManaged();
    return managedId ? { id: managedId, source: 'managed' } : null;
}
