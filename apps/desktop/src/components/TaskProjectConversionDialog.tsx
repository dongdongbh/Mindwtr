import { useState } from 'react';
import { type Task } from '@mindwtr/core';
import { useLanguage } from '../contexts/language-context';
import { Dialog, DialogBody, DialogFooter } from './ui/Dialog';
import { Button } from './ui/Button';
import { InboxNextActionDrafts } from './InboxNextActionDrafts';

export function TaskProjectConversionDialog({ task, onConfirm, onClose }: {
    task: Task; onConfirm: (title: string, nextActions: string[]) => Promise<void>; onClose: () => void;
}) {
    const { t } = useLanguage();
    const [title, setTitle] = useState(task.title);
    const [nextAction, setNextAction] = useState('');
    const [extraActions, setExtraActions] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);
    const nextActions = [nextAction, ...extraActions].map(value => value.trim()).filter(Boolean);
    const hasChecklist = Boolean(task.checklist?.length);
    const ready = Boolean(title.trim()) && (nextActions.length > 0 || hasChecklist);
    return <Dialog label={t('task.createProjectFromTask')} onClose={busy ? () => {} : onClose}>
        <DialogBody className="p-6 space-y-4">
            <h2 className="font-semibold">{t('task.createProjectFromTask')}</h2>
            <label className="block text-sm font-medium">{t('projects.projectName')}
                <input autoFocus value={title} onChange={event => setTitle(event.target.value)} disabled={busy}
                    className="mt-2 w-full rounded border border-border bg-background p-2 font-normal" />
            </label>
            <InboxNextActionDrafts t={t} nextActionDraft={nextAction} setNextActionDraft={setNextAction}
                extraActionDrafts={extraActions} setExtraActionDrafts={setExtraActions}
                labelClassName="text-sm text-foreground" inputClassName="bg-background" />
            {hasChecklist && <p className="text-sm text-muted-foreground">{t('process.checklistBecomesActions')}</p>}
            <p className="text-sm text-muted-foreground">{t('process.projectConversionHint')}</p>
        </DialogBody>
        <DialogFooter className="p-6 flex justify-end gap-2">
            <Button variant="secondary" disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
            <Button disabled={busy || !ready} title={ready ? undefined : t('process.nextActionRequired')} onClick={async () => {
                setBusy(true);
                try { await onConfirm(title.trim(), nextActions); } finally { setBusy(false); }
            }}>{t('task.createProjectFromTask')}</Button>
        </DialogFooter>
    </Dialog>;
}
