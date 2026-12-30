/** Project-wide autonomy thresholds on the external activity impact scale. @private decisions */
export const AUTONOMY_PRESETS = {
    cautious: { lowImpact: 1, highImpact: 2, sampleSize: 5 },
    balanced: { lowImpact: 2, highImpact: 3, sampleSize: 3 },
    autonomous: { lowImpact: 3, highImpact: 4, sampleSize: 2 },
} as const;
/** Named project autonomy preset. @private decisions */
export type AutonomyMode = keyof typeof AUTONOMY_PRESETS;
/** Effective validated autonomy settings. @private decisions */
export type DecisionPolicy = { mode: AutonomyMode; lowImpact: number; highImpact: number; sampleSize: number };
/** Validate cross-field thresholds before saving. @private decisions */
export function validateDecisionPolicy(value: DecisionPolicy): boolean {
    return Object.hasOwn(AUTONOMY_PRESETS, value.mode) &&
        Number.isFinite(value.lowImpact) && value.lowImpact >= 0 &&
        Number.isFinite(value.highImpact) && value.highImpact >= value.lowImpact &&
        Number.isSafeInteger(value.sampleSize) && value.sampleSize >= 2;
}
/** Resolve configured scalar values on top of a preset. @private decisions */
export function decisionPolicyOf(values: Readonly<Record<string, unknown>>): DecisionPolicy {
    const mode = (values['decisionAutonomy.mode'] ?? 'balanced') as AutonomyMode;
    const preset = Object.hasOwn(AUTONOMY_PRESETS, mode) ? AUTONOMY_PRESETS[mode] : AUTONOMY_PRESETS.balanced;
    const policy = { mode, lowImpact: values['decisionAutonomy.lowImpact'] as number ?? preset.lowImpact,
        highImpact: values['decisionAutonomy.highImpact'] as number ?? preset.highImpact,
        sampleSize: values['decisionAutonomy.sampleSize'] as number ?? preset.sampleSize };
    // Invalid cross-field settings must never increase autonomy.
    return validateDecisionPolicy(policy) ? policy : { mode: 'cautious', lowImpact: 0, highImpact: 0, sampleSize: 5 };
}
/** Stable sum on a decimal-logarithmic scale without overflow. Unknown is never zero. @private decisions */
export function cumulativeImpact(scores: readonly (number | null)[]): number | null {
    if (!scores.length || scores.some(score => score === null)) return null;
    const known = scores as readonly number[];
    const max = known.reduce((maximum, score) => Math.max(maximum, score), 0);
    return max + Math.log10(known.reduce((sum, score) => sum + 10 ** (score - max), 0));
}
