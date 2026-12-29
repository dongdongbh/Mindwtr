import { describe, expect, it } from 'vitest';
import type { Task } from './types';

import {
    MAX_REMEMBERED_PEOPLE,
    applyPersonAgendaOrder,
    parsePersonAgendaOrders,
    rememberPersonAgendaOrder,
    sanitizePersonAgendaOrders,
} from './person-agenda-order';

const task = (id: string) => ({ id }) as Task;
const ids = (tasks: Task[]) => tasks.map((item) => item.id);

describe('applyPersonAgendaOrder', () => {
    it('keeps the default order when nothing is stored', () => {
        expect(ids(applyPersonAgendaOrder([task('a'), task('b'), task('c')], undefined))).toEqual(['a', 'b', 'c']);
    });

    it('puts stored ids first, new items last in default order, and skips ids that left the list', () => {
        const discuss = [task('a'), task('new1'), task('b'), task('c'), task('new2')];
        expect(ids(applyPersonAgendaOrder(discuss, ['c', 'gone', 'a', 'b']))).toEqual(['c', 'a', 'b', 'new1', 'new2']);
    });
});

describe('rememberPersonAgendaOrder', () => {
    it('stores the order for one person without touching the others', () => {
        expect(rememberPersonAgendaOrder({ bo: ['x'] }, 'ana', ['b', 'a'])).toEqual({ bo: ['x'], ana: ['b', 'a'] });
    });

    it('keeps only the most recently reordered people', () => {
        let orders: Record<string, string[]> = {};
        for (let index = 0; index <= MAX_REMEMBERED_PEOPLE; index += 1) {
            orders = rememberPersonAgendaOrder(orders, `person-${index}`, ['a', 'b']);
        }
        orders = rememberPersonAgendaOrder(orders, 'person-1', ['b', 'a']);
        const people = Object.keys(orders);
        expect(people).toHaveLength(MAX_REMEMBERED_PEOPLE);
        expect(people).not.toContain('person-0');
        expect(people[people.length - 1]).toBe('person-1');
    });
});

describe('sanitizePersonAgendaOrders', () => {
    it('keeps string id lists and drops anything else', () => {
        expect(sanitizePersonAgendaOrders({ ana: ['a', 3, 'b'], bo: 'x', cy: [] }, {})).toEqual({ ana: ['a', 'b'] });
        expect(sanitizePersonAgendaOrders(['a'], {})).toEqual({});
        expect(sanitizePersonAgendaOrders(null, {})).toEqual({});
    });
});

describe('parsePersonAgendaOrders', () => {
    it('reads the text that the desktop app saved, and starts empty when it cannot be read', () => {
        expect(parsePersonAgendaOrders('{"ana":["b","a"]}')).toEqual({ ana: ['b', 'a'] });
        expect(parsePersonAgendaOrders('{"ana":["b"')).toEqual({});
        expect(parsePersonAgendaOrders(null)).toEqual({});
    });
});
