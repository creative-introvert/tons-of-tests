import type {Option} from 'effect';

import type {EvaluationSummary} from './Test.js';
import type {TestRun} from './Test.repository.js';

export {
    showStats as stats,
    showRunSummaries as runSummaries,
    showDiffStats as diffStats,
} from './internal/stats.js';
export {prepareSummary, prepareComparison} from './internal/summarize.js';

/** One run, or one variant without a baseline, in `Show.runSummaries`. */
export type RunSummary = {
    readonly name: string;
    readonly variant: string;
    readonly source: 'fresh' | 'cache' | 'snapshot';
    readonly retired: boolean;
    /** `None` when the variant has no baseline. */
    readonly summary: Option.Option<{
        readonly run: TestRun;
        readonly evaluations: ReadonlyArray<EvaluationSummary>;
    }>;
};
