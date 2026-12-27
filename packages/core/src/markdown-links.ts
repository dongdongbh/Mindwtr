export function isSafeMarkdownExternalHref(href: string): boolean {
    return /^(?:(?:https?|obsidian|upnote|joplin|message|x-devonthink-item|ms-windows-store):\/\/|(?:mailto|tel|mid):)/i.test(href);
}
