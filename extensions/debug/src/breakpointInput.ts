import { basename } from '@/lib/paths';
import { showInputBox } from '@/workbench/quickinput';
import { addBreakpoint, breakpointAt, updateBreakpoint } from './breakpoints';

export type BreakpointField = 'condition' | 'hitCondition' | 'logMessage';

const PROMPTS: Record<BreakpointField, { prompt: string; placeholder: string }> = {
    condition: { prompt: 'Break when the expression evaluates to true. Press Enter to accept, Escape to cancel.', placeholder: 'Expression, like x > 5' },
    hitCondition: { prompt: 'Break when the hit count condition is met. Press Enter to accept, Escape to cancel.', placeholder: 'Hit count, like 3 or >= 10' },
    logMessage: { prompt: 'Message to log when the breakpoint is hit. Expressions within {} are interpolated.', placeholder: 'Message, like x is {x}' },
};

/** Asks for a condition, hit count or log message and applies it to the breakpoint on the line, creating one if needed. */
export async function editBreakpoint(path: string, line: number, field: BreakpointField): Promise<void> {
    const existing = breakpointAt(path, line);
    const { prompt, placeholder } = PROMPTS[field];
    const value = await showInputBox({ title: `${basename(path)}:${line}`, prompt, placeholder, value: existing?.[field] ?? '' });
    if (value === undefined) return;
    const text = value.trim() || undefined;
    if (existing) updateBreakpoint(existing.id, { [field]: text });
    else if (text) addBreakpoint({ path, line, [field]: text });
}
