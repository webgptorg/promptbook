import type { ContractProblem, ContractRoute } from './app-platform.js';

/**
 * The independently negotiated capability for prioritizing an engine update.
 * @private vendored App platform contract
 */
export declare const ENGINE_UPDATE_PRIORITY_CAPABILITY: { readonly id: 'engine-update-priority'; readonly version: 1 };

/**
 * The independently negotiated capability for approving a manual engine update from the App.
 * @private vendored App platform contract
 */
export declare const ENGINE_UPDATE_MANUAL_CAPABILITY: { readonly id: 'engine-update-manual'; readonly version: 1 };

/**
 * The update priority and manual approval actions and the security view that reports their state.
 * @private vendored App platform contract
 */
export declare const ENGINE_UPDATE_PRIORITY_ROUTES: readonly ContractRoute[];

/**
 * The selected release was replaced or is no longer available for prioritization.
 * @private vendored App platform contract
 */
export declare function engineUpdateNotPending(): ContractProblem;
