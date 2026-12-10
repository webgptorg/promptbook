import type { OnboardingPrompt, OnboardingReply, OnboardingState } from '../../onboarding/contract.js';

/** Builds the fallback page from inert text and same-origin controls. */
function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
}

/** Calls the authenticated engine origin through the existing App API. */
async function call<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch('/api/v1' + path, init);
    if (!response.ok) {
        const problem = await response.json().catch(() => ({})) as { detail?: string; title?: string };
        throw new Error(problem.detail ?? problem.title ?? 'The engine is unavailable.');
    }
    return await response.json() as T;
}

/** Saves temporary uploads through the same files@1 endpoint as App. */
async function upload(files: FileList | null): Promise<string[]> {
    const ids: string[] = [];
    for (const file of Array.from(files ?? [])) {
        const data = new FormData();
        data.append('name', file.name);
        data.append('purpose', 'upload');
        data.append('file', file);
        ids.push((await call<{ id: string }>('/files', { method: 'POST', body: data })).id);
    }
    return ids;
}

/** Takes the clipboard file list, falling back to items for browsers that only expose images there. */
function transferredFiles(transfer: DataTransfer): File[] {
    const files = Array.from(transfer.files);
    if (files.length > 0) return files;
    return Array.from(transfer.items).flatMap(item => {
        const file = item.kind === 'file' ? item.getAsFile() : null;
        return file === null ? [] : [file];
    });
}

/** Lets the brief collect files with paste and drop through its existing native file picker. */
function enableBriefAttachments(brief: HTMLInputElement | HTMLTextAreaElement, input: HTMLInputElement): void {
    const add = (files: readonly File[]): void => {
        const selection = new DataTransfer();
        for (const file of [...Array.from(input.files ?? []), ...files]) selection.items.add(file);
        input.files = selection.files;
    };
    brief.addEventListener('paste', (event) => {
        const files = event.clipboardData ? transferredFiles(event.clipboardData) : [];
        if (files.length === 0) return;
        event.preventDefault();
        add(files);
    });
    brief.addEventListener('dragover', (event) => {
        if (!event.dataTransfer?.types.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
    });
    brief.addEventListener('drop', (event) => {
        if (!event.dataTransfer) return;
        const files = transferredFiles(event.dataTransfer);
        if (files.length === 0 && !event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        if (files.length > 0) add(files);
    });
}

/** Onboarding remains usable through a service restart or the transition to the real project. */
const main = document.querySelector('main')!;
const signInPath = '/_ptbk/harness-terminal';
const error = element('p');
error.setAttribute('role', 'alert');
let resumeDeferred = false;
let poll: number | undefined;

/** Loads the latest state, retrying a dropped connection at the handoff. */
async function refresh(): Promise<void> {
    try {
        render(await call<OnboardingState>('/onboarding'));
    } catch (failure) {
        error.textContent = (failure as Error).message;
        main.replaceChildren(element('h1', 'Project initialization'), error, button('Retry', () => refresh()));
    }
}

/** Submits an action with the current prompt's revision. */
async function submit(reply: OnboardingReply): Promise<void> {
    const state = await call<OnboardingState>('/onboarding/answer', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(reply),
    }).catch(async (failure: unknown) => {
        // Another connected client may have moved the wizard on.
        await refresh();
        throw failure;
    });
    render(state);
}

/** Handles a button once and exposes failures without discarding its inputs. */
function button(label: string, action: () => Promise<void>): HTMLButtonElement {
    const control = element('button', label);
    control.type = 'button';
    control.onclick = () => {
        control.disabled = true;
        error.textContent = '';
        void action().catch((failure: unknown) => { error.textContent = (failure as Error).message; }).finally(() => { control.disabled = false; });
    };
    return control;
}

/** Renders the contract's current prompt and its local HTML form controls. */
function controls(prompt: OnboardingPrompt): HTMLElement[] {
    const answer = async (value: Extract<OnboardingReply, { action: 'answer' }>['answer']): Promise<void> =>
        await submit({ promptId: prompt.id, action: 'answer', answer: value });
    switch (prompt.kind) {
        case 'secret': {
            const input = element('input');
            input.type = 'password';
            input.autocomplete = 'off';
            input.maxLength = 4096;
            input.setAttribute('aria-label', prompt.label);
            const help = element('a', 'Get an API key');
            help.href = prompt.helpUrl ?? '#';
            help.target = '_blank';
            help.rel = 'noopener noreferrer';
            return [...(prompt.helpUrl ? [help] : []), input, button('Verify', async () => {
                const value = input.value;
                input.value = '';
                await answer({ kind: 'secret', value });
            })];
        }
        case 'upload': {
            const files = element('input');
            files.type = 'file';
            files.multiple = prompt.maxFiles > 1;
            files.setAttribute('aria-label', prompt.question);
            return [files, button('Continue', async () => answer({ kind: 'upload', fileIds: await upload(files.files) }))];
        }
        case 'text': {
            const input = element(prompt.multiline ? 'textarea' : 'input');
            input.setAttribute('aria-label', prompt.question);
            input.value = prompt.initial;
            if (input instanceof HTMLTextAreaElement) { input.rows = 8; input.cols = 60; }
            const files = element('input');
            files.type = 'file';
            files.multiple = true;
            files.setAttribute('aria-label', 'Attach files');
            if (prompt.attachments) enableBriefAttachments(input, files);
            return [input, ...(prompt.attachments ? [files] : []), button('Continue', async () => answer({ kind: 'text', text: input.value, fileIds: await upload(files.files) }))];
        }
        case 'choice': {
            const choices = prompt.choices.map((choice) => {
                const option = element('input');
                option.type = prompt.multiple ? 'checkbox' : 'radio';
                option.name = 'choice';
                option.value = choice.id;
                option.disabled = choice.disabled;
                option.checked = prompt.initial.includes(choice.id);
                const label = element('label');
                label.append(option, document.createTextNode(' ' + choice.label));
                const row = element('p');
                row.append(label);
                if (choice.description) row.append(element('small', ' ' + choice.description));
                return { option, row, featured: choice.featured !== false };
            });
            let expanded = false;
            const more = button('Show more', async () => {
                expanded = !expanded;
                update();
            });
            const update = (): void => {
                for (const { row, option, featured } of choices) row.hidden = !expanded && !featured && !option.checked;
                more.hidden = !expanded && choices.every(({ row }) => !row.hidden);
                more.textContent = expanded ? 'Show less' : 'Show more';
                more.setAttribute('aria-expanded', String(expanded));
            };
            for (const { option } of choices) option.onchange = update;
            update();
            return [...choices.map(({ row }) => row), more, button('Continue', async () => answer({ kind: 'choice', choiceIds: choices.filter(({ option }) => option.checked).map(({ option }) => option.value) }))];
        }
        case 'confirm': {
            if (prompt.hint?.endsWith(signInPath)) {
                const link = element('a', 'Open sign-in');
                link.href = signInPath;
                return [link, button(prompt.confirmLabel, async () => answer({ kind: 'confirm', confirmed: true }))];
            }
            return [button(prompt.confirmLabel, async () => answer({ kind: 'confirm', confirmed: true })), button(prompt.declineLabel, async () => answer({ kind: 'confirm', confirmed: false }))];
        }
        case 'harness-login': {
            const link = element('a', 'Open provider sign-in');
            link.href = prompt.url;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            if (prompt.method === 'return-code') {
                const input = element('input');
                input.type = 'password';
                input.autocomplete = 'off';
                input.maxLength = 512;
                input.setAttribute('aria-label', 'Code returned by the provider');
                return [link, input, button('Verify sign-in', async () => {
                    const returnCode = input.value;
                    input.value = '';
                    await answer({ kind: 'harness-login', returnCode });
                })];
            }
            return [link, element('p', prompt.userCode ? 'One-time code ' + prompt.userCode : ''), element('p', 'Waiting for sign-in…'),
                button('Use native terminal', async () => {
                    const response = await fetch(signInPath, {
                        method: 'POST', headers: { 'content-type': 'application/json' },
                        body: JSON.stringify({ action: 'fallback', promptId: prompt.id }),
                    });
                    if (!response.ok && response.status !== 409) throw new Error('Could not switch to the terminal.');
                    await refresh();
                })];
        }
    }
}

/** Displays the shared state. A deferred draft is still available for later continuation. */
function render(state: OnboardingState): void {
    window.clearTimeout(poll);
    error.textContent = '';
    const title = element('h1', 'Project initialization');
    if (state.status === 'completed') {
        const home = element('a', 'Open project');
        home.href = '/';
        main.replaceChildren(title, element('p', 'The project is ready.'), home);
    } else if (state.deferred && !resumeDeferred) {
        main.replaceChildren(title, element('p', 'Initialization saved.'), error, button('Resume setup', async () => {
            resumeDeferred = true;
            await refresh();
        }));
    } else if (!state.prompt) {
        main.replaceChildren(title, element('p', 'The engine is working…'), error);
        poll = window.setTimeout(() => { void refresh(); }, 1000);
    } else {
        const prompt = state.prompt;
        title.textContent = prompt.title;
        const facts = (prompt.details ?? []).map(detail => element('p', detail.label + ': ' + detail.text));
        const alternatives = (prompt.alternatives ?? []).map(alternative => {
            if (!alternative.href) return button(alternative.label, async () => submit({ promptId: prompt.id, action: 'alternative', alternativeId: alternative.id }));
            const link = element('a', alternative.label);
            link.href = alternative.href;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            return link;
        });
        main.replaceChildren(title, element('p', prompt.question), ...(prompt.hint ? [element('p', prompt.hint)] : []),
            ...facts, ...(prompt.error ? [element('p', prompt.error)] : []), error, ...controls(prompt), ...alternatives,
            ...(prompt.canGoBack ? [button('Back', async () => submit({ promptId: prompt.id, action: 'back' }))] : []),
            ...(state.canDefer ? [button('Continue later', async () => {
                resumeDeferred = false;
                render(await call<OnboardingState>('/onboarding/defer', { method: 'POST' }));
            })] : []));
        if (prompt.kind === 'harness-login') poll = window.setTimeout(() => { void refresh(); }, 1000);
    }
    for (const activity of state.activity) main.append(element('p', activity.label + ': ' + activity.status + (activity.detail ? ' - ' + activity.detail : '')));
}

void refresh();
