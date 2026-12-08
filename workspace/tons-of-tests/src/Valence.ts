/**
 * Whether more is better (`POSITIVE`), less is better (`NEGATIVE`), or neither
 * (`NEUTRAL`). `sign(after - before) * valence` is positive when a change from
 * `before` to `after` is better.
 */
export type Valence = -1 | 0 | 1;
// `as const` keeps the literal types when a suite is stored in a variable.
export const POSITIVE = 1 as const;
export const NEUTRAL = 0 as const;
export const NEGATIVE = -1 as const;
