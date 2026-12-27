import { describe, expect, it } from 'vitest';
import { defaultRangeExtractor } from '@tanstack/react-virtual';
import { createGroupCollision } from './TaskReorderArea';
import { keepRowMounted } from './virtual-list';

const rect = (top: number) => ({ top, bottom: top + 40, left: 0, right: 200, width: 200, height: 40 });
const rows = { a: rect(0), b: rect(40), c: rect(140), d: rect(180) };
const groups = new Map([['a', 0], ['b', 0], ['c', 1], ['d', 1]]);

const dropTargets = (insideOnly: boolean, activeId: string, y: number, withPointer = true) => createGroupCollision(groups, insideOnly)({
    active: { id: activeId },
    collisionRect: rect(y - 20),
    droppableContainers: Object.keys(rows).map((id) => ({ id })),
    droppableRects: new Map(Object.entries(rows)),
    pointerCoordinates: withPointer ? { x: 10, y } : null,
} as never).map(({ id }) => id);

describe('createGroupCollision (#1590)', () => {
    it('finds the nearest row of the same group', () => {
        expect(dropTargets(true, 'a', 65)[0]).toBe('b');
        expect(dropTargets(true, 'd', 150)[0]).toBe('c');
        expect(dropTargets(true, 'a', 90)[0]).toBe('b');
    });

    it('finds no row over another group', () => {
        expect(dropTargets(true, 'a', 160)).toEqual([]);
        expect(dropTargets(true, 'c', 20)).toEqual([]);
    });

    it('uses the nearest row of the group everywhere when the list allows it, and for the keyboard', () => {
        expect(dropTargets(false, 'a', 160)[0]).toBe('b');
        expect(dropTargets(true, 'a', 160, false)[0]).toBe('b');
    });
});

describe('keepRowMounted (#1590)', () => {
    const range = { startIndex: 50, endIndex: 52, overscan: 1, count: 100 };

    it('adds the dragged row to the rows on the screen', () => {
        expect(keepRowMounted(3)(range)).toEqual([3, 49, 50, 51, 52, 53]);
        expect(keepRowMounted(51)(range)).toEqual(defaultRangeExtractor(range));
    });
});
