/** Features that can use their own language model instead of the default. */
export const MODEL_OVERRIDE_USE_CASES = ["draft"] as const;

export type ModelOverrideUseCase = (typeof MODEL_OVERRIDE_USE_CASES)[number];

/**
 * The own language model of each feature that has one, as a selection key
 * "<providerInstanceId>::language::<id>". Never Amical Cloud.
 */
export type ModelOverrides = Partial<Record<ModelOverrideUseCase, string>>;
