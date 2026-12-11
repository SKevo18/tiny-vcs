import { describe, expect, test } from 'bun:test';
import { commentSyntax, findCommentTag, TODO_SEARCH_PATTERN } from './todoMatch';

const find = (text: string, language: string) => findCommentTag(text, commentSyntax(language));
const tagOf = (text: string, language: string) => find(text, language)?.tag;

describe('findCommentTag', () => {
    test('finds tags after line comment markers', () => {
        expect(find('// TODO: fix this', 'typescript')).toEqual({ tag: 'TODO', index: 3 });
        expect(find('const x = 1; // FIXME(kevin) later', 'typescript')).toEqual({ tag: 'FIXME', index: 16 });
        expect(tagOf('//TODO no space', 'go')).toBe('TODO');
        expect(tagOf('/// HACK doc comment', 'rust')).toBe('HACK');
        expect(tagOf('    # XXX: python', 'python')).toBe('XXX');
        expect(tagOf('-- BUG in the query', 'sql')).toBe('BUG');
        expect(tagOf('key = 1 ; TODO', 'ini')).toBe('TODO');
        expect(tagOf('% TODO erlang', 'erlang')).toBe('TODO');
        expect(tagOf("' TODO visual basic", 'vb')).toBe('TODO');
        expect(tagOf('// TODO', 'typescript')).toBe('TODO');
    });

    test('finds tags in block comments', () => {
        expect(tagOf('/* TODO: block */', 'c')).toBe('TODO');
        expect(tagOf('/** FIXME doc */', 'typescript')).toBe('FIXME');
        expect(tagOf('   * TODO describe the parameter', 'java')).toBe('TODO');
        expect(tagOf('x = 1 /* ok */ /* TODO later */', 'c')).toBe('TODO');
        expect(tagOf('<!-- TODO: markdown comment -->', 'markdown')).toBe('TODO');
        expect(tagOf('{- TODO haskell -}', 'haskell')).toBe('TODO');
    });

    test('ignores prose and strings', () => {
        expect(find('Lists every TODO comment of the workspace.', 'markdown')).toBeUndefined();
        expect(find('# TODO heading in markdown', 'markdown')).toBeUndefined();
        expect(find('const s = "// TODO: not a comment";', 'typescript')).toBeUndefined();
        expect(find("description: 'Shows TODO and FIXME comments',", 'typescript')).toBeUndefined();
        expect(find('x = "# TODO" + y', 'python')).toBeUndefined();
        expect(find('const PATTERN = String.raw`(//|#|;)\\s*(TODO|FIXME)\\b`;', 'typescript')).toBeUndefined();
        expect(find("' TODO is a string here", 'typescript')).toBeUndefined();
        expect(find('total = a * TODO_COUNT', 'typescript')).toBeUndefined();
        expect(find('Write a TODO list.', 'plaintext')).toBeUndefined();
    });

    test('needs the tag as a whole word followed by a separator', () => {
        expect(find('// TODOS are fine', 'typescript')).toBeUndefined();
        expect(find('// todo lowercase', 'typescript')).toBeUndefined();
        expect(find('// see the TODO below', 'typescript')).toBeUndefined();
        expect(find('// TODO.md lists them', 'typescript')).toBeUndefined();
    });

    test('keeps scanning past strings and lifetimes', () => {
        expect(tagOf('const url = "http://example.com"; // TODO: move', 'typescript')).toBe('TODO');
        expect(tagOf("fn f<'a>(x: &'a str) {} // TODO", 'rust')).toBe('TODO');
        expect(tagOf('s = "escaped \\" quote" # FIXME', 'python')).toBe('FIXME');
    });

    test('uses common markers for unknown languages', () => {
        expect(tagOf('# TODO in some config', 'unknown-language')).toBe('TODO');
        expect(find('TODO at line start', 'unknown-language')).toBeUndefined();
    });
});

describe('TODO_SEARCH_PATTERN', () => {
    test('catches every comment form the matcher accepts', () => {
        const regex = new RegExp(TODO_SEARCH_PATTERN);
        for (const line of ['// TODO', '# FIXME', '/* HACK', ' * XXX', '-- BUG', '<!-- TODO', '; TODO', '% TODO', "' TODO"]) expect(regex.test(line)).toBe(true);
    });
});
