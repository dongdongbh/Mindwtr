import type { TranslateFn } from './i18n';
import { en, type EnglishLabelKey } from './i18n/locales/en';
import type { NativeHostErrorCode, NativeHostResult } from './native-host-contract';

export const createRefusal = (t: () => TranslateFn) => (code: NativeHostErrorCode, labelKey: EnglishLabelKey): NativeHostResult<never> => (
    { ok: false, error: { code, message: en[labelKey], userText: t()(labelKey) } }
);
