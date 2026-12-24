import type { ContractRoute } from './app-platform.js';

/** Focused owner-only App contract. @private vendored App platform contract */
export declare const PROJECT_INTEGRATION_ROUTES: readonly ContractRoute[];
export declare const PROJECT_INTEGRATIONS_CAPABILITY: { readonly id: string; readonly version: number };
export type ProjectIntegrationInput = {
    name: string;
    enabled: boolean;
    kind: 'http' | 'sse' | 'stdio' | 'skill';
    url?: string;
    command?: string;
    args?: string[];
    credential?: string;
    envKey?: string;
};
export type ProjectIntegration = ProjectIntegrationInput & { approved: boolean; status: string; tools: string[]; skills: string[]; agents: string[] };
export type ProjectIntegrations = {
    items: ProjectIntegration[];
    credentials: { name: string; kind: 'api-key' | 'bearer' | 'oauth'; updatedAt: string }[];
    attention: { id: string; message: string; name: string }[];
    imports: ('claude' | 'codex' | 'cursor')[];
};
type Target = { name: string; item: ProjectIntegrationInput };
export type ManageProjectIntegrationsBody =
    | { op: 'save'; item: ProjectIntegrationInput }
    | { op: 'enable' | 'disable' | 'remove' | 'test' | 'forget-credential'; name: string }
    | ({ op: 'approve' } & Target)
    | ({ op: 'credential'; kind: 'api-key' | 'bearer'; value: string; header?: string } & Target)
    | ({ op: 'oauth'; clientId?: string } & Target)
    | { op: 'oauth-finish'; callbackUrl: string }
    | { op: 'preview'; source: 'claude' | 'codex' | 'cursor' | 'json' | 'toml'; content?: string }
    | { op: 'dismiss' }
    | { op: 'reject'; id: string }
    | { op: 'approve-script'; id: string };
export type ProjectIntegrationResult = { message: string; authorizationUrl?: string; candidates?: ProjectIntegrationInput[] };
export declare const ManageProjectIntegrationsBody: { parse(value: unknown): ManageProjectIntegrationsBody };
export declare const ProjectIntegrationInput: { parse(value: unknown): ProjectIntegrationInput };
export declare const ProjectIntegrations: { parse(value: unknown): ProjectIntegrations };
