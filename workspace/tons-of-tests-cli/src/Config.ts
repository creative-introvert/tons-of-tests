import type * as PT from '@creative-introvert/tons-of-tests';

export type AppConfigShape<
    I = unknown,
    O = unknown,
    T = unknown,
    V extends PT.Test.EvaluationsBound = PT.Test.Evaluations<
        O,
        T,
        never,
        never
    >,
    S = PT.Test.TestSuite<
        I,
        O,
        T,
        never,
        never,
        PT.Test.Evaluations<O, T, never, never>
    >,
> = {
    testSuite: PT.Test.TestSuite<
        I,
        O,
        T,
        unknown,
        unknown,
        PT.Test.CheckEvaluations<O, T, V>
    > &
        PT.Test.InferTestSuite<S>;
    /**
     * Snapshot database. Only `commit` creates or changes this file.
     * With `:memory:`, baselines last for the shared repository layer's lifetime.
     */
    snapshotPath: string;
    /**
     * Disposable cache filename. Defaults to `.cache/tons-of-tests/<hash>.sqlite`
     * under the invocation's working directory. The hash is SHA-256 of the normalized
     * absolute snapshot path, or of `:memory:` and the absolute working directory.
     * A `:memory:` snapshot still uses this disk cache by default.
     *
     * The cache keeps only the latest cached run per snapshot identity, suite, and
     * variant, even when several snapshot databases share this filename.
     * `--cached` reuses that cached run if complete, even after program code changes.
     * Missing, running, or failed cached runs rerun. Complete empty cached runs are reusable.
     *
     * Set `:memory:` to keep the cache only for the repository layer's lifetime.
     * File paths must refer to different cache and snapshot files.
     */
    cachePath?: string | undefined;
    /**
     * Colors follow the valences of the suite's evaluations. Current settings apply
     * to fresh, cached, and committed reports.
     */
    displayConfig?: Partial<PT.DisplayConfig.DisplayConfig> | undefined;
    concurrency?: number | undefined;
};
