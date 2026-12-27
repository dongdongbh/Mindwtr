import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { useLanguage } from '../../../contexts/language-context';
import { SettingRow } from './SettingRow';

type Status = 'available' | 'pending' | 'moved' | 'unsupported';

export function DataLocation() {
    const { t } = useLanguage();
    const [status, setStatus] = useState<Status>('unsupported');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    useEffect(() => {
        void invoke<Status>('data_location_status').then(setStatus).catch(() => setStatus('unsupported'));
    }, []);

    if (status === 'unsupported') return null;
    const choose = async () => {
        setBusy(true);
        setError('');
        try {
            if (await invoke<boolean>('choose_data_location')) setStatus('pending');
        } catch (reason) {
            setError(typeof reason === 'string' ? reason : t('settings.feedback.saveFailed'));
        } finally {
            setBusy(false);
        }
    };
    const description = status === 'pending'
        ? 'Quit and reopen Mindwtr to move your data. Keep the destination drive connected.'
        : status === 'moved'
            ? 'Using a custom folder. The original data was retained as a backup.'
            : 'Move all workspaces, attachments and snapshots to another local folder on the next launch.';

    return (
        <SettingRow settingsKey={null} title={t('workspaces.dataFolder')} description={description} padded>
            {status === 'available' && (
                <button type="button" disabled={busy} onClick={() => void choose()}
                    className="rounded-md border px-3 py-2 text-sm hover:bg-muted disabled:opacity-50">
                    {t('settings.selectFolder')}
                </button>
            )}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        </SettingRow>
    );
}
