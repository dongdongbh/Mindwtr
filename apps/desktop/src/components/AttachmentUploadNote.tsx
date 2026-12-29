import { getAttachmentUploadNoteKey, useTaskStore, type Attachment } from '@mindwtr/core';

type AttachmentUploadNoteProps = {
    attachment: Attachment;
    t: (key: string) => string;
};

export function AttachmentUploadNote({ attachment, t }: AttachmentUploadNoteProps) {
    useTaskStore((state) => state.settings?.lastSyncAt);
    const noteKey = getAttachmentUploadNoteKey(attachment);
    return noteKey ? <div className="text-[11px] text-muted-foreground">{t(noteKey)}</div> : null;
}
