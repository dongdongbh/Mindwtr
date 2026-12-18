import React, { createContext, useCallback, useContext, useState, useEffect } from 'react';

import { type Language, getSystemDefaultLanguage, getTranslationsSync, loadTranslations, loadStoredLanguageSync, resolveFeatureFlags, resolvePriorityLabelKey, saveStoredLanguageSync, useTaskStore } from '@mindwtr/core';
export type { Language };

interface LanguageContextType {
    language: Language;
    setLanguage: (lang: Language) => void;
    t: (key: string) => string;
    refreshRegionalFormats?: () => void;
}


const LanguageContext = createContext<LanguageContextType | undefined>(undefined);


export function getCurrentUiLanguage(): Language {
    if (typeof localStorage === 'undefined') return 'en';
    return loadStoredLanguageSync(localStorage, getSystemDefaultLanguage());
}

export function LanguageProvider({
    children,
    initialLanguage,
    persistLanguage = true,
}: {
    children: React.ReactNode;
    initialLanguage?: Language;
    persistLanguage?: boolean;
}) {
    const isTest = import.meta.env.MODE === 'test' || import.meta.env.VITEST || process.env.NODE_ENV === 'test';
    const [language, setLanguageState] = useState<Language>(() => {
        if (isTest) return 'en';
        return initialLanguage ?? getCurrentUiLanguage();
    });
    const [translationsMap, setTranslationsMap] = useState<Record<string, string>>({});
    const [fallbackTranslations, setFallbackTranslations] = useState<Record<string, string>>(() => getTranslationsSync('en'));
    const [, setRegionalFormatRevision] = useState(0);
    const refreshRegionalFormats = useCallback(() => {
        setRegionalFormatRevision((revision) => revision + 1);
    }, []);

    useEffect(() => {
        if (isTest) return;
        setLanguageState(initialLanguage ?? getCurrentUiLanguage());
        if (!fallbackTranslations['app.name']) {
            loadTranslations('en').then(setFallbackTranslations).catch(() => setFallbackTranslations({}));
        }
    }, [fallbackTranslations, initialLanguage, isTest]);

    useEffect(() => {
        if (isTest) return;
        let active = true;
        loadTranslations(language).then((map) => {
            if (active) setTranslationsMap(map);
        }).catch(() => {
            if (active) setTranslationsMap({});
        });
        return () => {
            active = false;
        };
    }, [isTest, language]);

    const setLanguage = (lang: Language) => {
        if (persistLanguage && typeof localStorage !== 'undefined') {
            saveStoredLanguageSync(localStorage, lang);
        }
        setLanguageState(lang);
    };

    const matrixLabels = useTaskStore((state) => resolveFeatureFlags(state.settings).matrix);
    const t = (key: string): string => {
        const resolved = resolvePriorityLabelKey(key, matrixLabels);
        return translationsMap[resolved] || fallbackTranslations[resolved] || resolved;
    };

    return (
        <LanguageContext.Provider value={{ language, setLanguage, t, refreshRegionalFormats }}>
            {children}
        </LanguageContext.Provider>
    );
}

export function useLanguage() {
    const context = useContext(LanguageContext);
    if (!context) {
        throw new Error('useLanguage must be used within a LanguageProvider');
    }
    return context;
}


export function useDocumentationLanguage(): Language {
    return useContext(LanguageContext)?.language ?? 'en';
}
