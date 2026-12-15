import { createContext } from 'react';

export const TaskEditorPaneContext = createContext(false);

type TaskEditorOwnership = { editingTaskId: string | null; editorPane: { taskId: string } | null };

export const isRowTaskEditorOpen = ({ editingTaskId, editorPane }: TaskEditorOwnership): boolean => (
    editingTaskId !== null && editingTaskId !== editorPane?.taskId
);
