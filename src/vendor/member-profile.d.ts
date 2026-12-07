import type { ContractRoute, ContractSchema } from './app-platform.js';

/** The bounded name schema shared with app.ptbk.io. @private App profile contract */
export declare const MemberDisplayName: ContractSchema<string>;

/** The independently negotiated, authenticated self-profile routes. @private App profile contract */
export declare const MEMBER_PROFILE_ROUTES: readonly ContractRoute[];
