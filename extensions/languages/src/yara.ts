import * as monaco from 'monaco-editor';

const KEYWORDS = [
    'rule',
    'private',
    'global',
    'meta',
    'strings',
    'condition',
    'import',
    'include',
    'and',
    'or',
    'not',
    'all',
    'any',
    'none',
    'of',
    'them',
    'for',
    'in',
    'at',
    'matches',
    'contains',
    'icontains',
    'startswith',
    'istartswith',
    'endswith',
    'iendswith',
    'iequals',
    'defined',
];

const CONSTANTS = ['true', 'false', 'filesize', 'entrypoint'];

const MODIFIERS = ['nocase', 'wide', 'ascii', 'fullword', 'xor', 'base64', 'base64wide', 'private'];

const TYPES = ['int8', 'int16', 'int32', 'uint8', 'uint16', 'uint32', 'int8be', 'int16be', 'int32be', 'uint8be', 'uint16be', 'uint32be'];

const language: monaco.languages.IMonarchLanguage = {
    defaultToken: '',
    keywords: KEYWORDS,
    constants: CONSTANTS,
    modifiers: MODIFIERS,
    typeKeywords: TYPES,
    operators: ['==', '!=', '<=', '>=', '<', '>', '+', '-', '*', '\\', '%', '&', '|', '^', '~', '<<', '>>', '..', '='],
    symbols: /[=><!~?:&|+\-*/^%.\\]+/,
    tokenizer: {
        root: [
            [/\b(rule)(\s+)([A-Za-z_]\w*)/, ['keyword', '', 'entity.name.type']],
            [/[$#@!][A-Za-z_\d]*\*?/, 'variable'],
            [/[A-Za-z_]\w*/, { cases: { '@keywords': 'keyword', '@constants': 'constant.language', '@modifiers': 'storage.modifier', '@typeKeywords': 'support.function', '@default': 'identifier' } }],
            { include: '@whitespace' },
            [/=\s*\{/, { token: 'delimiter.bracket', next: '@hex' }],
            [/\/(?=[^/*\s])(?:[^/\\\n]|\\.)+\/[is]*/, 'string.regexp'],
            [/"/, { token: 'string.quote', next: '@string' }],
            [/0x[0-9a-fA-F]+/, 'constant.numeric.hex'],
            [/\d+(?:KB|MB)?/, 'constant.numeric'],
            [/[{}()[\]]/, '@brackets'],
            [/@symbols/, { cases: { '@operators': 'keyword.operator', '@default': '' } }],
            [/[,:]/, 'delimiter'],
        ],
        hex: [
            [/\}/, { token: 'delimiter.bracket', next: '@pop' }],
            [/~?[0-9a-fA-F?]{2}/, 'constant.numeric.hex'],
            [/\[\s*\d*\s*-?\s*\d*\s*\]/, 'string.regexp'],
            [/[|()]/, 'keyword.operator'],
            { include: '@whitespace' },
        ],
        string: [
            [/[^\\"]+/, 'string'],
            [/\\./, 'constant.character.escape'],
            [/"/, { token: 'string.quote', next: '@pop' }],
        ],
        whitespace: [
            [/[ \t\r\n]+/, ''],
            [/\/\*/, 'comment', '@comment'],
            [/\/\/.*$/, 'comment'],
        ],
        comment: [
            [/[^/*]+/, 'comment'],
            [/\*\//, 'comment', '@pop'],
            [/[/*]/, 'comment'],
        ],
    },
};

/** Monarch tokenizer for YARA rules. The language id and its comment configuration come from the editor language table. */
export function registerYara(): void {
    monaco.languages.setMonarchTokensProvider('yara', language);
}
