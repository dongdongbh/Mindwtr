import { describe, expect, it, vi } from 'vitest';
import { resolvePushTarget, type PushTargetCandidate, type PushTargetPorts } from './calendar-push-target';

const shared: PushTargetCandidate = { id: 'shared', usable: true };

const ports = (overrides: Partial<PushTargetPorts<PushTargetCandidate>> = {}) => {
    const calls: string[] = [];
    const built: PushTargetPorts<PushTargetCandidate> = {
        getSelectedId: async () => 'shared',
        clearSelectedId: vi.fn(async () => { calls.push('clear'); }),
        listTargets: async () => [shared],
        ensureManaged: vi.fn(async () => 'managed'),
        onUnavailable: vi.fn((id: string) => { calls.push(`unavailable:${id}`); }),
        onListUnreadable: vi.fn(() => 'skip-run' as const),
        ...overrides,
    };
    return { ports: built, calls };
};

describe('resolvePushTarget', () => {
    it('uses the chosen calendar when the list holds it and it is usable', async () => {
        const { ports: built, calls } = ports();
        expect(await resolvePushTarget(built)).toEqual({ id: 'shared', source: 'selected', candidate: shared });
        expect(calls).toEqual([]);
        expect(built.ensureManaged).not.toHaveBeenCalled();
    });

    it.each([
        ['missing', []],
        ['not usable', [{ id: 'shared', usable: false }]],
    ])('clears a chosen calendar that is %s, then uses the managed calendar', async (_case, targets) => {
        const { ports: built, calls } = ports({ listTargets: async () => targets });
        expect(await resolvePushTarget(built)).toEqual({ id: 'managed', source: 'managed' });
        expect(calls).toEqual(['clear', 'unavailable:shared']);
    });

    it.each([
        ['skip-run', null, 0],
        ['use-managed', { id: 'managed', source: 'managed' }, 1],
    ] as const)('never clears the choice when the list read throws (%s)', async (answer, expected, managedCalls) => {
        const error = new Error('list unreadable');
        const { ports: built, calls } = ports({
            listTargets: async () => { throw error; },
            onListUnreadable: vi.fn(() => answer),
        });
        expect(await resolvePushTarget(built)).toEqual(expected);
        expect(built.onListUnreadable).toHaveBeenCalledWith(error);
        expect(calls).toEqual([]);
        expect(built.ensureManaged).toHaveBeenCalledTimes(managedCalls);
    });

    it('leaves a failed clear to the platform instead of treating it as an unreadable list', async () => {
        const failure = new Error('storage full');
        const { ports: built } = ports({
            listTargets: async () => [],
            clearSelectedId: async () => { throw failure; },
        });
        await expect(resolvePushTarget(built)).rejects.toBe(failure);
        expect(built.onListUnreadable).not.toHaveBeenCalled();
        expect(built.onUnavailable).not.toHaveBeenCalled();
    });

    it('lets the platform stop the run or refuse a listed calendar', async () => {
        const stopped = ports({ admitSelected: async () => 'stop' });
        expect(await resolvePushTarget(stopped.ports)).toBeNull();
        expect(stopped.calls).toEqual([]);
        expect(stopped.ports.ensureManaged).not.toHaveBeenCalled();

        const refused = ports({ admitSelected: async () => 'fall-back' });
        expect(await resolvePushTarget(refused.ports)).toEqual({ id: 'managed', source: 'managed' });
        expect(refused.calls).toEqual(['clear', 'unavailable:shared']);
    });

    it('uses the managed calendar when nothing is chosen, and nothing when it cannot be made', async () => {
        const unchosen = ports({ getSelectedId: async () => null });
        expect(await resolvePushTarget(unchosen.ports)).toEqual({ id: 'managed', source: 'managed' });
        const unmade = ports({ getSelectedId: async () => null, ensureManaged: async () => null });
        expect(await resolvePushTarget(unmade.ports)).toBeNull();
    });
});
