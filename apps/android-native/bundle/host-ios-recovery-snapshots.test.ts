import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, runInContext } from 'node:vm';
import { transform } from 'esbuild';

test('iOS sync settings never ask the Android snapshot folder, which iOS does not have', async () => {
    const source = readFileSync(join(import.meta.dir, 'host-entry.ts'), 'utf8');
    const start = source.indexOf('const createIosManualSync');
    const end = source.indexOf('\nlet ', start);
    expect(start >= 0 && end > start).toBe(true);
    let captured: Record<string, unknown> | null = null;
    const sandbox = createContext({
        nativeSyncBindings: { listRecoverySnapshots: async () => { throw new Error('fileList is not a function'); } },
        createNativeSync: (bindings: Record<string, unknown>) => { captured = bindings; return {}; },
        iosDropboxCapability: {}, iosCloudKitAvailable: () => false,
    });
    runInContext((await transform(source.slice(start, end) + '\nglobalThis.created = createIosManualSync();', { loader: 'ts', target: 'es2022' })).code, sandbox);
    expect(captured).not.toBeNull();
    expect(captured!.listRecoverySnapshots).toBeUndefined();
});
