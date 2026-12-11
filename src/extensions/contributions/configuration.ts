import { type Disposer, DisposerBag } from '../../lib/emitter';
import { isMac, isWindows } from '../../lib/platform';
import { registerDefaultKeybindings, type KeybindingRule } from '../../lib/keybindings';
import { registerLanguageDefaults } from '../../lib/settings';
import { registerSettings, SETTINGS, type SettingSchema } from '../../lib/settings-schema';
import type { ExtensionDescription } from '../registry';
import { isRecord } from './parse';

const TYPE_DEFAULTS: Record<SettingSchema['type'], unknown> = { string: '', number: 0, boolean: false, object: {}, array: [], null: null };

function settingType(value: unknown, fallback: unknown): SettingSchema['type'] {
    const types = (Array.isArray(value) ? value : [value]).map((t) => (t === 'integer' ? 'number' : t));
    const known = types.find((t): t is SettingSchema['type'] => typeof t === 'string' && t !== 'null' && t in TYPE_DEFAULTS);
    if (known) return known;
    if (types.includes('null')) return 'null';
    if (Array.isArray(fallback)) return 'array';
    return fallback === null ? 'null' : (typeof fallback as SettingSchema['type']);
}

/** Turns one `properties` entry of a configuration contribution into a setting schema. */
export function toSettingSchema(property: Record<string, unknown>): SettingSchema {
    const type = settingType(property.type, property.default);
    const description = [property.description, property.markdownDescription, property.deprecationMessage].find((d) => typeof d === 'string') as string | undefined;
    return {
        type: type in TYPE_DEFAULTS ? type : 'object',
        default: Object.hasOwn(property, 'default') ? property.default : TYPE_DEFAULTS[type],
        description: description ?? '',
        enum: Array.isArray(property.enum) ? property.enum.map(String) : undefined,
    };
}

/** `contributes.configuration`, one object or an array of them, each with `properties`. Keys Tiny VSC defines stay as they are. */
export function applyConfiguration(_extension: ExtensionDescription, value: unknown): Disposer {
    const schemas: Record<string, SettingSchema> = {};
    for (const section of Array.isArray(value) ? value : [value]) {
        if (!isRecord(section) || !isRecord(section.properties)) continue;
        for (const [key, property] of Object.entries(section.properties)) {
            if (isRecord(property) && !Object.hasOwn(SETTINGS, key)) schemas[key] = toSettingSchema(property);
        }
    }
    return registerSettings(schemas);
}

/** `contributes.configurationDefaults`. Plain keys change the default, `[language]` sections add language defaults. */
export function applyConfigurationDefaults(_extension: ExtensionDescription, value: unknown): Disposer | undefined {
    if (!isRecord(value)) return undefined;
    const bag = new DisposerBag();
    for (const [key, override] of Object.entries(value)) {
        const languages = [...key.matchAll(/\[([^\]]+)\]/g)].map((match) => match[1]);
        if (languages.length) {
            if (isRecord(override)) for (const language of languages) bag.add(registerLanguageDefaults(language, override));
            continue;
        }
        const existing = SETTINGS[key];
        bag.add(registerSettings({ [key]: existing ? { ...existing, default: override } : toSettingSchema({ default: override }) }));
    }
    return bag.dispose;
}

/** `contributes.keybindings`, preferring the `mac`, `win` or `linux` key for this platform like VS Code. */
export function applyKeybindings(_extension: ExtensionDescription, value: unknown): Disposer | undefined {
    const platformKey = isMac ? 'mac' : isWindows ? 'win' : 'linux';
    const rules: KeybindingRule[] = [];
    for (const entry of Array.isArray(value) ? value : [value]) {
        if (!isRecord(entry) || typeof entry.command !== 'string') continue;
        const key = entry[platformKey] ?? entry.key;
        if (typeof key !== 'string' || !key) continue;
        rules.push({ key, command: entry.command, when: typeof entry.when === 'string' ? entry.when : undefined, args: entry.args });
    }
    return rules.length ? registerDefaultKeybindings(rules) : undefined;
}
