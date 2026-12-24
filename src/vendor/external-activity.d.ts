import type { ContractRoute } from './app-platform.js';

/**
 * The App contract's independently negotiated external activity routes.
 *
 * @private vendored App platform contract
 */
export declare const EXTERNAL_ACTIVITY_ROUTES: readonly ContractRoute[];

/**
 * The App's external activity capability.
 *
 * @private vendored App platform contract
 */
export declare const EXTERNAL_ACTIVITY_CAPABILITY: { readonly id: string; readonly version: number };

/** Additive planned-card support on the external activity routes. @private vendored App platform contract */
export declare const EXTERNAL_ACTIVITY_CARDS_CAPABILITY: { readonly id: string; readonly version: number };
