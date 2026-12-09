import type {Option} from 'effect';

import type {EvaluationStats} from './Test.js';
import type {TestRun} from './Test.repository.js';

export {
    showStats as stats,
    showRunStats as runStats,
    showDiffStats as diffStats,
} from './internal/stats.js';
export {prepareResults, prepareComparison} from './internal/summarize.js';

/** One run, or one variant without a baseline, in `Show.runStats`. */
export type RunStats = {
    readonly suite: string;
    readonly variant: string;
    readonly source: 'fresh' | 'cache' | 'snapshot';
    readonly removed: boolean;
    /** `None` when the variant has no baseline. */
    readonly stats: Option.Option<{
        readonly run: TestRun;
        readonly evaluations: ReadonlyArray<EvaluationStats>;
    }>;
};
