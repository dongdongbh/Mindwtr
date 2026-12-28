import { useState } from 'react';

export function useKeptDateText(detectedText: string | undefined) {
    const [keptDateText, keepDateText] = useState<string>();
    if (keptDateText !== undefined && keptDateText !== detectedText) keepDateText(undefined);
    return { keptDateText, keepDateText };
}
