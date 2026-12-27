
export function isSafeMarkdownExternalHref(href: string): boolean {
    return /^(?:https?:\/\/|mailto:|tel:|obsidian:\/\/|upnote:\/\/|message:\/\/|x-devonthink-item:\/\/)/i.test(href);
}
