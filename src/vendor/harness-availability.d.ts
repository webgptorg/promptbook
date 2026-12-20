import type { ContractRoute } from './app-platform.js';

/**
 * Strict response schemas from the companion App contract for routes containing harness availability.
 * Request schemas, permissions and routing remain in the engine-pinned base contract.
 *
 * @private vendored App platform contract
 */
export declare const HARNESS_AVAILABILITY_RESPONSES: Readonly<Record<string, NonNullable<ContractRoute['responses'][200]> | undefined>>;
