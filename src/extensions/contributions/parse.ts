import * as jsonc from 'jsonc-parser';

/** Parses JSON with comments and trailing commas, which VS Code allows in grammars, themes and snippets. */
export function parseJsonc(text: string, path: string): unknown {
    const errors: jsonc.ParseError[] = [];
    const value: unknown = jsonc.parse(text, errors, { allowTrailingComma: true });
    if (value === undefined && errors.length) throw new Error(`${path} is not valid JSON (${jsonc.printParseErrorCode(errors[0].error)} at offset ${errors[0].offset})`);
    return value;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function decodeEntities(text: string): string {
    return text.replaceAll(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name: string) => {
        if (name.startsWith('#x') || name.startsWith('#X')) return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
        if (name.startsWith('#')) return String.fromCodePoint(Number.parseInt(name.slice(1), 10));
        return ENTITIES[name] ?? whole;
    });
}

interface Token {
    tag: string;
    closing: boolean;
    selfClosing: boolean;
    text: string;
}

function* plistTokens(xml: string): Generator<Token> {
    const pattern = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<(\/?)(\w+)[^>]*?(\/?)>|([^<]+)/g;
    for (const match of xml.matchAll(pattern)) {
        if (match[1] !== undefined) yield { tag: '#text', closing: false, selfClosing: false, text: match[1] };
        else if (match[3]) yield { tag: match[3], closing: match[2] === '/', selfClosing: match[4] === '/', text: '' };
        else if (match[5] !== undefined) yield { tag: '#text', closing: false, selfClosing: false, text: decodeEntities(match[5]) };
    }
}

/**
 * Converts an XML property list, the format of `.tmLanguage` and `.tmTheme` files, into plain values.
 * Dates stay strings and data stays base64.
 */
export function parsePlist(xml: string): unknown {
    const tokens = [...plistTokens(xml)].filter((t) => t.tag !== '#text' || t.text.trim() !== '' || t.closing);
    let index = 0;
    const textUntil = (tag: string): string => {
        let text = '';
        while (index < tokens.length && !(tokens[index].closing && tokens[index].tag === tag)) text += tokens[index++].text;
        index++;
        return text;
    };
    const value = (): unknown => {
        const token = tokens[index++];
        if (!token) throw new Error('unexpected end of plist');
        if (token.tag === 'plist') return token.selfClosing ? undefined : value();
        if (token.selfClosing) return { true: true, false: false, string: '', dict: {}, array: [] }[token.tag];
        switch (token.tag) {
            case 'dict': {
                const out: Record<string, unknown> = {};
                while (index < tokens.length && !(tokens[index].closing && tokens[index].tag === 'dict')) {
                    if (tokens[index++].tag !== 'key') throw new Error('plist dict entry without key');
                    const key = textUntil('key');
                    const entry = value();
                    if (key !== '__proto__') out[key] = entry;
                }
                index++;
                return out;
            }
            case 'array': {
                const out: unknown[] = [];
                while (index < tokens.length && !(tokens[index].closing && tokens[index].tag === 'array')) out.push(value());
                index++;
                return out;
            }
            case 'integer':
            case 'real':
                return Number(textUntil(token.tag).trim());
            case 'string':
            case 'date':
            case 'data':
                return textUntil(token.tag);
            default:
                throw new Error(`unexpected <${token.tag}> in plist`);
        }
    };
    return value();
}
