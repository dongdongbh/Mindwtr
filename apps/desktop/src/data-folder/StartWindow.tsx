import { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getTranslator } from '@mindwtr/core';
import { DataFolderWindow } from './DataFolderWindow';
import type { StartChoice, StartScreen } from './start-screen';

export function StartWindow({ first, language }: { first: StartScreen | null; language: string }) {
    const [screen, setScreen] = useState(first);
    const [isBusy, setIsBusy] = useState(false);
    const [isStopping, setIsStopping] = useState(false);
    const isRunning = useRef(false);

    useEffect(() => {
        const listening = listen<StartScreen>('data-folder-screen', ({ payload }) => {
            setScreen(payload);
            if (payload.state !== 'copying' && payload.state !== 'checking') setIsStopping(false);
        });
        return () => void listening.then((stop) => stop());
    }, []);

    const run = useCallback(async (command: string, args?: Record<string, unknown>) => {
        if (isRunning.current) return;
        isRunning.current = true;
        setIsBusy(true);
        try {
            await invoke(command, args);
        } finally {
            isRunning.current = false;
            setIsBusy(false);
            setIsStopping(false);
        }
    }, []);

    if (!screen) return null;
    return (
        <DataFolderWindow
            screen={screen}
            language={language}
            t={getTranslator(language)}
            isBusy={isBusy && screen.state !== 'copying' && screen.state !== 'checking'}
            isStopping={isStopping}
            choose={(choice: StartChoice) => void run('data_folder_choose', { choice })}
            findFolder={() => void run('data_folder_find')}
            cancel={() => {
                setIsStopping(true);
                void invoke('data_folder_cancel');
            }}
        />
    );
}
