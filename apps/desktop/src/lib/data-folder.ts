import { getCurrentUiLanguage } from '../contexts/language-context';
import type { Problem } from '../data-folder/start-screen';
import { invokeNative } from './tauri-invoke';
import { coerceDesktopTextSize, TEXT_SIZE_STORAGE_KEY } from './text-size';
import { coerceDesktopThemeMode, THEME_STORAGE_KEY } from './theme';
import { saveBeforeRestart } from './workspaces';

export type DataFolderOffer = 'move' | 'portable' | 'fixed';

export type DataFolderCopy = {
    folder: string;
    size: number | null;
    isThere: boolean;
    canDelete: boolean;
    mayDiffer: boolean;
};

export type DataFolderInfo = {
    folder: string;
    size: number | null;
    isMoved: boolean;
    copies: DataFolderCopy[];
};

export type MovePreview = {
    folder: string;
    size: number;
    free: number;
    isPrivate: boolean;
};

export const currentWindowLook = () => ({
    language: getCurrentUiLanguage(),
    theme: coerceDesktopThemeMode(localStorage.getItem(THEME_STORAGE_KEY)) ?? 'system',
    textSize: coerceDesktopTextSize(localStorage.getItem(TEXT_SIZE_STORAGE_KEY)),
});

export const isDataFolderProblem = (error: unknown): error is Problem => (
    typeof error === 'object' && error !== null && typeof (error as Problem).reason === 'string'
);

export const getDataFolderOffer = () => invokeNative<DataFolderOffer | null>('data_folder_offer');

export const getDataFolderInfo = () => invokeNative<DataFolderInfo>('data_folder_info');

export const previewDataFolderMove = (chosen: string | null) => (
    invokeNative<MovePreview>('data_folder_preview', { chosen })
);

export async function moveDataFolder(chosen: string | null): Promise<void> {
    await saveBeforeRestart();
    await invokeNative('data_folder_move', { chosen, look: currentWindowLook() });
}

export const deleteDataFolderCopy = (folder: string) => invokeNative('data_folder_delete_copy', { folder });

export const forgetDataFolderCopy = (folder: string) => invokeNative('data_folder_forget_copy', { folder });
