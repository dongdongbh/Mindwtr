const ANNOUNCER_ID = 'mindwtr-live-announcer';

export function announce(message: string): void {
    if (typeof document === 'undefined' || !message) return;
    let region = document.getElementById(ANNOUNCER_ID);
    if (!region) {
        region = document.createElement('div');
        region.id = ANNOUNCER_ID;
        region.className = 'sr-only';
        region.setAttribute('role', 'status');
        region.setAttribute('aria-live', 'polite');
        document.body.appendChild(region);
    }
    region.textContent = '';
    region.textContent = message;
}
