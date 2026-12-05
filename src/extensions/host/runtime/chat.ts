import { Disposable, EventEmitter } from './events';
import { reportIgnored } from './host';

export enum LanguageModelChatMessageRole {
    User = 1,
    Assistant = 2,
}

export enum LanguageModelChatToolMode {
    Auto = 1,
    Required = 2,
}

export enum ChatResultFeedbackKind {
    Unhelpful = 0,
    Helpful = 1,
}

export class LanguageModelTextPart {
    value: string;

    constructor(value: string) {
        this.value = value;
    }
}

export class LanguageModelToolCallPart {
    callId: string;
    name: string;
    input: object;

    constructor(callId: string, name: string, input: object) {
        this.callId = callId;
        this.name = name;
        this.input = input;
    }
}

export class LanguageModelToolResultPart {
    callId: string;
    content: unknown[];

    constructor(callId: string, content: unknown[]) {
        this.callId = callId;
        this.content = content;
    }
}

export class LanguageModelPromptTsxPart {
    value: unknown;

    constructor(value: unknown) {
        this.value = value;
    }
}

export class LanguageModelDataPart {
    data: Uint8Array;
    mimeType: string;

    constructor(data: Uint8Array, mimeType: string) {
        this.data = data;
        this.mimeType = mimeType;
    }

    static json(value: unknown, mime = 'text/x-json'): LanguageModelDataPart {
        return new LanguageModelDataPart(new TextEncoder().encode(JSON.stringify(value, undefined, '\t')), mime);
    }

    static text(value: string, mime = 'text/plain'): LanguageModelDataPart {
        return new LanguageModelDataPart(new TextEncoder().encode(value), mime);
    }
}

export class LanguageModelToolResult {
    content: unknown[];

    constructor(content: unknown[]) {
        this.content = content;
    }
}

type MessageContent = string | (LanguageModelTextPart | LanguageModelToolCallPart | LanguageModelToolResultPart)[];

export class LanguageModelChatMessage {
    role: LanguageModelChatMessageRole;
    content: (LanguageModelTextPart | LanguageModelToolCallPart | LanguageModelToolResultPart)[];
    name: string | undefined;

    constructor(role: LanguageModelChatMessageRole, content: MessageContent, name?: string) {
        this.role = role;
        this.content = typeof content === 'string' ? [new LanguageModelTextPart(content)] : content;
        this.name = name;
    }

    static User(content: MessageContent, name?: string): LanguageModelChatMessage {
        return new LanguageModelChatMessage(LanguageModelChatMessageRole.User, content, name);
    }

    static Assistant(content: MessageContent, name?: string): LanguageModelChatMessage {
        return new LanguageModelChatMessage(LanguageModelChatMessageRole.Assistant, content, name);
    }
}

export class LanguageModelError extends Error {
    readonly code: string;

    constructor(message?: string, code = 'Unknown') {
        super(message);
        this.name = 'LanguageModelError';
        this.code = code;
    }

    static NoPermissions(message?: string): LanguageModelError {
        return new LanguageModelError(message, 'NoPermissions');
    }

    static Blocked(message?: string): LanguageModelError {
        return new LanguageModelError(message, 'Blocked');
    }

    static NotFound(message?: string): LanguageModelError {
        return new LanguageModelError(message, 'NotFound');
    }
}

class Part {
    readonly value: unknown;

    constructor(value: unknown) {
        this.value = value;
    }
}

export class ChatResponseMarkdownPart extends Part {}
export class ChatResponseFileTreePart extends Part {}
export class ChatResponseAnchorPart extends Part {}
export class ChatResponseProgressPart extends Part {}
export class ChatResponseReferencePart extends Part {}
export class ChatResponseCommandButtonPart extends Part {}

export class ChatRequestTurn {
    readonly prompt: string;
    readonly participant: string;
    readonly command: string | undefined;

    constructor(prompt: string, command: string | undefined, participant: string) {
        this.prompt = prompt;
        this.command = command;
        this.participant = participant;
    }
}

export class ChatResponseTurn {
    readonly response: readonly unknown[];
    readonly participant: string;
    readonly command: string | undefined;

    constructor(response: readonly unknown[], participant: string, command?: string) {
        this.response = response;
        this.participant = participant;
        this.command = command;
    }
}

export const chatTypes = {
    LanguageModelChatMessageRole,
    LanguageModelChatToolMode,
    ChatResultFeedbackKind,
    LanguageModelTextPart,
    LanguageModelToolCallPart,
    LanguageModelToolResultPart,
    LanguageModelPromptTsxPart,
    LanguageModelDataPart,
    LanguageModelToolResult,
    LanguageModelChatMessage,
    LanguageModelError,
    ChatResponseMarkdownPart,
    ChatResponseFileTreePart,
    ChatResponseAnchorPart,
    ChatResponseProgressPart,
    ChatResponseReferencePart,
    ChatResponseCommandButtonPart,
    ChatRequestTurn,
    ChatResponseTurn,
};

/** The `vscode.chat` namespace. Tiny VSC has no chat view, so participants are kept and reported as ignored. */
export function createChatNamespace(extensionId: string) {
    return {
        createChatParticipant: (id: string, requestHandler: unknown) => {
            reportIgnored(extensionId, 'chat.createChatParticipant');
            const feedback = new EventEmitter<unknown>();
            return {
                id,
                requestHandler,
                iconPath: undefined as unknown,
                followupProvider: undefined as unknown,
                onDidReceiveFeedback: feedback.event,
                dispose: () => feedback.dispose(),
            };
        },
        registerChatVariableResolver: () => {
            reportIgnored(extensionId, 'chat.registerChatVariableResolver');
            return new Disposable(() => undefined);
        },
    };
}

/** The `vscode.lm` namespace. Tiny VSC offers no language models or tools. */
export function createLmNamespace(extensionId: string) {
    const noTools = (api: string) => {
        reportIgnored(extensionId, `lm.${api}`);
        return Promise.reject(LanguageModelError.NotFound(`Tiny VSC has no language model tools, so vscode.lm.${api} cannot run`));
    };
    return {
        tools: [] as readonly unknown[],
        onDidChangeChatModels: new EventEmitter<void>().event,
        selectChatModels: () => {
            reportIgnored(extensionId, 'lm.selectChatModels');
            return Promise.resolve([]);
        },
        registerTool: () => {
            // A thrown error here would fail activation, so the tool is accepted and only invoking a tool rejects.
            reportIgnored(extensionId, 'lm.registerTool');
            return new Disposable(() => undefined);
        },
        invokeTool: () => noTools('invokeTool'),
        registerChatModelProvider: () => {
            reportIgnored(extensionId, 'lm.registerChatModelProvider');
            return new Disposable(() => undefined);
        },
        registerLanguageModelChatProvider: () => {
            reportIgnored(extensionId, 'lm.registerLanguageModelChatProvider');
            return new Disposable(() => undefined);
        },
        registerMcpServerDefinitionProvider: () => {
            reportIgnored(extensionId, 'lm.registerMcpServerDefinitionProvider');
            return new Disposable(() => undefined);
        },
    };
}
