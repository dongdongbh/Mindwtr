import { StrictMode } from 'react';
import ReactDOM from 'react-dom/client';
import { invokeNative } from '../lib/tauri-invoke';
import { getSystemDefaultLanguage, isSupportedLanguage, loadTranslations } from '@mindwtr/core';
import '../index.css';
import { applyDesktopTextSize, coerceDesktopTextSize } from '../lib/text-size';
import { applyDesktopPlatform } from '../lib/platform-attribute';
import { applyThemeMode, coerceDesktopThemeMode } from '../lib/theme';
import { StartWindow } from './StartWindow';
import type { StartScreen } from './start-screen';

type Start = {
    screen: StartScreen | null;
    look: { language: string; theme: string; textSize: string } | null;
};

async function start() {
    const { screen, look } = await invokeNative<Start>('data_folder_start');
    const language = look && isSupportedLanguage(look.language) ? look.language : getSystemDefaultLanguage();
    applyThemeMode(coerceDesktopThemeMode(look?.theme) ?? 'system');
    applyDesktopPlatform();
    applyDesktopTextSize(coerceDesktopTextSize(look?.textSize));
    document.documentElement.lang = language;
    await loadTranslations(language);
    ReactDOM.createRoot(document.getElementById('root')!).render(
        <StrictMode>
            <StartWindow first={screen} language={language} />
        </StrictMode>,
    );
}

void start();
