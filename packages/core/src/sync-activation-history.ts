import type { SyncBackend } from './sync-service-utils';

const activatedBackends = new Set<SyncBackend>();

export const noteSyncBackendActivated = (backend: SyncBackend): void => {
    if (backend !== 'off') activatedBackends.add(backend);
};

export const takeSyncBackendActivation = (backend: SyncBackend): boolean => activatedBackends.delete(backend);
