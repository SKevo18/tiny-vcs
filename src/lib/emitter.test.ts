import { describe, expect, test } from 'bun:test';
import { DisposerBag } from './emitter';

describe('DisposerBag', () => {
    test('disposes last added first and runs disposers added after dispose at once', () => {
        const calls: string[] = [];
        const bag = new DisposerBag();
        bag.add(() => calls.push('first'));
        bag.add(() => calls.push('second'));
        bag.dispose();
        expect(calls).toEqual(['second', 'first']);
        bag.add(() => calls.push('late'));
        expect(calls).toEqual(['second', 'first', 'late']);
        bag.dispose();
        expect(calls).toEqual(['second', 'first', 'late']);
    });
});
