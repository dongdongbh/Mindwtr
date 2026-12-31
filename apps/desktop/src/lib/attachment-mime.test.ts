import { expect, it } from 'vitest';

import { inferAttachmentMimeTypeFromUri } from './attachment-mime';

it.each([
    ['/home/a/Photo #2?.JPG', 'image/jpeg'],
    ['C:\\Files\\Report #2.pdf', 'application/pdf'],
    ['Report #2.pdf', 'application/pdf'],
    ['https://example.com/report.pdf?name=a.png#page', 'application/pdf'],
    ['/home/a.pdf/notes', null],
    ['Report', null],
])('reads the type of %s as %s', (uri, expected) => {
    expect(inferAttachmentMimeTypeFromUri(uri)).toBe(expected);
});
