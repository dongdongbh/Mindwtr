import { useEffect, useState } from 'react';
import { reportError } from '../../../lib/report-error';
import { invokeNative, invokeNativeOr } from '../../../lib/tauri-invoke';
import { Button } from '../../ui/Button';
import type { SettingsLabels } from './labels';
import { SettingRow, SettingsCard, SettingsSectionHeader } from './SettingRow';

export function AlwaysOpenLinksSection({ t, showsHeader }: { t: SettingsLabels; showsHeader: boolean }) {
    const [types, setTypes] = useState<string[]>([]);

    useEffect(() => {
        let active = true;
        invokeNativeOr<string[]>([], 'list_always_open_link_types')
            .then((saved) => { if (active) setTypes(saved); })
            .catch((error) => reportError('Failed to read always open link types', error));
        return () => { active = false; };
    }, []);

    if (types.length === 0) return null;

    const reset = async () => {
        try {
            await invokeNative('reset_always_open_link_types');
            setTypes([]);
        } catch (error) {
            reportError('Failed to reset always open link types', error);
        }
    };

    return (
        <>
            {showsHeader && <SettingsSectionHeader>{t.privacy}</SettingsSectionHeader>}
            <SettingsCard>
                <SettingRow padded settingsKey="alwaysOpenLinks" title={t.alwaysOpenLinks} description={types.join(', ')}>
                    <Button variant="secondary" size="sm" onClick={() => void reset()}>{t.alwaysOpenLinksReset}</Button>
                </SettingRow>
            </SettingsCard>
        </>
    );
}
