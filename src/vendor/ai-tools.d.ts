import type { ContractRoute, ContractSchema } from './app-platform.js';

/**
 * Focused v1 AI tool route schemas separating enabled tools from neutral catalog entries.
 * @private vendored App platform contract
 */
export declare const AI_TOOL_ROUTES: readonly ContractRoute[];

/**
 * The strict AI tool list schema, with the optional catalog separate from the enabled list.
 * @private vendored App platform contract
 */
export declare const AiToolList: ContractSchema;
