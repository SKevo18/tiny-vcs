import { describe, expect, test } from 'bun:test';
import { CallHierarchyItem, SymbolKind, SymbolTag, TypeHierarchyItem } from '../runtime/language-types';
import { fromHierarchyItem } from '../runtime/languages-hierarchy';
import { Range } from '../runtime/types';
import { Uri } from '../runtime/uri';
import { semanticTokenRule, semanticTokenType, toHierarchyItem } from './languages-convert';

describe('hierarchy items', () => {
    test('a call hierarchy item crosses to the window with one based ranges and its session', () => {
        const item = new CallHierarchyItem(SymbolKind.Function, 'handle', 'pkg/server', Uri.file('/w/server.go'), new Range(9, 0, 20, 1), new Range(9, 5, 9, 11));
        item.tags = [SymbolTag.Deprecated];
        const dto = fromHierarchyItem(item, 4, 2);
        expect(dto).toMatchObject({ session: 4, id: 2, name: 'handle', kind: SymbolKind.Function, detail: 'pkg/server', uri: 'file:///w/server.go', tags: [1] });
        expect(toHierarchyItem(dto)).toEqual({
            name: 'handle',
            kind: SymbolKind.Function,
            detail: 'pkg/server',
            uri: 'file:///w/server.go',
            range: { startLineNumber: 10, startColumn: 1, endLineNumber: 21, endColumn: 2 },
            selectionRange: { startLineNumber: 10, startColumn: 6, endLineNumber: 10, endColumn: 12 },
            tags: [1],
        });
    });

    test('empty details and tags are left out', () => {
        const dto = fromHierarchyItem(new TypeHierarchyItem(SymbolKind.Class, 'Shape', '', Uri.file('/w/a.java'), new Range(0, 0, 1, 0), new Range(0, 6, 0, 11)), 1, 0);
        expect(dto.detail).toBeUndefined();
        expect(dto.tags).toBeUndefined();
        expect(toHierarchyItem(dto).kind).toBe(SymbolKind.Class);
    });
});

describe('semantic token names', () => {
    test('standard types become their TextMate scope with a marker that only theme semantic rules match', () => {
        expect(semanticTokenType('function')).toBe('entity.name.function.~function');
        expect(semanticTokenType('keyword')).toBe('');
        expect(semanticTokenRule('function')).toBe('entity.name.function.~function');
        expect(semanticTokenRule('variable.readonly')).toBe('variable.other.readwrite.~variable.readonly');
        expect(semanticTokenRule('*.deprecated')).toBeUndefined();
        expect(semanticTokenRule('keyword')).toBeUndefined();
    });

    test('contributed types follow contributed scopes, then super types', () => {
        const contributions = { superTypes: new Map([['annotation', 'type'], ['loop', 'loop']]), scopes: new Map([['lifetime', 'storage.modifier.lifetime.rust']]) };
        expect(semanticTokenType('annotation', contributions)).toBe('entity.name.type.~annotation');
        expect(semanticTokenType('lifetime', contributions)).toBe('storage.modifier.lifetime.rust.~lifetime');
        expect(semanticTokenType('loop', contributions)).toBe('');
        expect(semanticTokenType('unknown', contributions)).toBe('');
    });
});
