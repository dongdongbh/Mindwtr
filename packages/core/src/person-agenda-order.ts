import type { Task } from './types';

export const PERSON_AGENDA_ORDER_STORAGE_KEY = 'mindwtr:view:person:v1';
export const PERSON_LATER_OPEN_STORAGE_KEY = 'mindwtr:view:person:later-open:v1';
export const MAX_REMEMBERED_PEOPLE = 50;

export type PersonAgendaOrders = Record<string, string[]>;

export const EMPTY_PERSON_AGENDA_ORDERS: PersonAgendaOrders = {};

export function applyPersonAgendaOrder(discuss: readonly Task[], orderIds: readonly string[] | undefined): Task[] {
    if (!orderIds?.length) return [...discuss];
    const rank = new Map(orderIds.map((id, index) => [id, index]));
    const unranked = orderIds.length;
    return [...discuss].sort((a, b) => (rank.get(a.id) ?? unranked) - (rank.get(b.id) ?? unranked));
}

export function rememberPersonAgendaOrder(
    orders: PersonAgendaOrders,
    personKey: string,
    orderIds: string[],
): PersonAgendaOrders {
    const others = Object.entries(orders).filter(([key]) => key !== personKey);
    return Object.fromEntries([...others.slice(-(MAX_REMEMBERED_PEOPLE - 1)), [personKey, orderIds]]);
}

export function sanitizePersonAgendaOrders(value: unknown, fallback: PersonAgendaOrders): PersonAgendaOrders {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return fallback;
    const entries = Object.entries(value).flatMap(([key, ids]) => {
        if (!Array.isArray(ids)) return [];
        const kept = ids.filter((id): id is string => typeof id === 'string');
        return kept.length ? [[key, kept] as const] : [];
    });
    return Object.fromEntries(entries.slice(-MAX_REMEMBERED_PEOPLE));
}

export function parsePersonAgendaOrders(stored: string | null | undefined): PersonAgendaOrders {
    if (!stored) return EMPTY_PERSON_AGENDA_ORDERS;
    try {
        return sanitizePersonAgendaOrders(JSON.parse(stored), EMPTY_PERSON_AGENDA_ORDERS);
    } catch {
        return EMPTY_PERSON_AGENDA_ORDERS;
    }
}
