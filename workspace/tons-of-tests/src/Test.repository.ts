import {NodeCrypto, NodeServices} from '@effect/platform-node';
import {
    Context,
    Effect,
    Layer,
    type Option,
    type Schema,
    type Stream,
} from 'effect';
import {SqlClient} from 'effect/sql';

import {
    makeTestRepository,
    TestRepositoryStorage,
} from './internal/Test.repository.sqlite.js';
import type {RepositoryError} from './RepositoryError.js';
import type {TestResult, TestResultOf} from './Test.js';
import type {TestRun} from './TestRun.js';

export {TestRun} from './TestRun.js';

type EvaluationSchemas = Readonly<
    Record<
        string,
        {
            readonly schemas: {
                readonly actual: Schema.Codec<unknown, unknown>;
                readonly expected: Schema.Codec<unknown, unknown>;
            };
        }
    >
>;

/** Pass the suite itself. Codecs must be deterministic and require no Effect services. */
export type TestResultSchemas<
    I = unknown,
    V extends EvaluationSchemas = EvaluationSchemas,
> = {
    readonly schemas: {
        readonly testCase: {readonly input: Schema.Codec<I, unknown>};
    };
    readonly evaluations: V;
};

/**
 * Keeps only the latest cached run per snapshot identity, suite, and variant in a
 * disposable cache. A new cached run replaces the old one, even if it later fails.
 * Only explicit commits write snapshots and baseline pointers. Snapshots
 * stay unchanged, and history is never pruned.
 *
 * Reading a missing snapshot file returns no snapshots without creating the file.
 * Unsupported snapshot formats fail without changing the file. Unsupported cache
 * formats are discarded. Neither store has upgrade migrations.
 */
export type TestRepositoryShape = {
    /**
     * Read the selected run in pages of 100 results, ordered by case, then by
     * the suite's declared evaluation order at the time each result was saved.
     * Cached reads keep the same rows until the stream closes.
     * Results of an evaluation the suite no longer defines fail with
     * `TestEvaluationNotFound`. If the cached run was already replaced, fail with
     * `TestRunReplaced` instead of reading its successor.
     */
    getTestResultsStream: <
        I = unknown,
        V extends EvaluationSchemas = EvaluationSchemas,
    >(
        testRun: TestRun,
        suite: TestResultSchemas<I, V>,
        /**
         * Match at most 50 pairs of case and evaluation per call. Results keep their
         * stored order.
         */
        matching?: ReadonlyArray<Pick<TestResult, 'caseHash' | 'evaluation'>>,
    ) => Stream.Stream<TestResultOf<I, V>, RepositoryError>;
    /**
     * Replace the latest cached run with a new `Running` cached run and call
     * `execute` once. The callback can be interrupted. Save `Complete` after callback
     * success, including empty runs.
     * Save `Failed` after a callback failure, synchronous throw, defect, or
     * interruption. Return success only after saving `Complete`.
     *
     * Database errors propagate. If execution and finalization both fail, preserve
     * both causes. A failed final write or abrupt process exit can leave the cached run
     * `Running`; it cannot be reused or committed.
     */
    withTestRun: <A, E = never, R = never>(
        input: {suite: string; variant: string},
        execute: (testRun: TestRun) => Effect.Effect<A, E, R>,
    ) => Effect.Effect<{run: TestRun; value: A}, E | RepositoryError, R>;
    /** Read an exact store and ID. A replaced cached run is missing. */
    getTestRun: (
        run: Pick<TestRun, 'store' | 'id'>,
    ) => Effect.Effect<Option.Option<TestRun>, RepositoryError>;
    /** Read the latest cached run in any state, including a complete empty run. */
    getLatestTestRun: (input: {
        suite: string;
        variant: string;
    }) => Effect.Effect<Option.Option<TestRun>, RepositoryError>;
    /**
     * Read the selected snapshot without creating a missing snapshot file.
     * A missing baseline is `None`; a complete empty baseline is `Some`.
     */
    getBaselineTestRun: (input: {
        suite: string;
        variant: string;
    }) => Effect.Effect<Option.Option<TestRun>, RepositoryError>;
    /**
     * Save the exact selected cached runs and their baseline pointers in one snapshot
     * transaction. Return snapshots in selection order. Every selected cached run must
     * still exist and be `Complete` before a snapshot writer opens. Each suite and
     * variant may appear only once.
     *
     * Copy stored values, measures, order, and tags without running programs or codecs.
     * A failed transaction leaves all snapshots and baselines unchanged. Recommitting
     * a cached run reuses its execution UUID's snapshot. Selecting a snapshot
     * restores its baseline. The cache stays reusable after commit.
     *
     * Close file-backed snapshot writers before returning success, so copying the
     * snapshot file alone preserves the saved results.
     */
    commitTestRuns: (
        runs: readonly TestRun[],
    ) => Effect.Effect<readonly TestRun[], RepositoryError>;
    /**
     * List snapshots by descending ID, including removed variants.
     * `limit` must be 1–100; the next page has `id < before`.
     */
    listTestRuns: (input: {
        suite: string;
        variant?: string;
        before?: number;
        limit: number;
    }) => Effect.Effect<
        ReadonlyArray<TestRun & {readonly isBaseline: boolean}>,
        RepositoryError
    >;
    /** List variants that have snapshots, ordered by variant ID, with each selected baseline. */
    listVariantBaselines: (
        suite: string,
    ) => Effect.Effect<
        ReadonlyArray<{variant: string; baseline: Option.Option<TestRun>}>,
        RepositoryError
    >;
    /** Only `Running` cached runs accept writes. Complete and failed runs cannot change. */
    insertTestResult: <I>(
        input: TestResult<I>,
        testRun: TestRun,
        suite: TestResultSchemas<I>,
    ) => Effect.Effect<void, RepositoryError>;
    /**
     * Check the cached run's state inside each batch transaction before writing.
     * Stores each result's position in the suite's declared evaluations, so reads
     * keep that order.
     */
    insertTestResults: <I>(
        inputs: ReadonlyArray<TestResult<I>>,
        testRun: TestRun,
        suite: TestResultSchemas<I>,
    ) => Effect.Effect<void, RepositoryError>;
};

export class TestRepository extends Context.Service<
    TestRepository,
    TestRepositoryShape
>()('@creative-introvert/tons-of-tests/TestRepository') {
    /**
     * Keep cache rows separate by `snapshotIdentity`, even when repositories share a
     * cache filename. Cache and snapshot paths must refer to different files.
     * With `:memory:`, each store lasts for this layer's lifetime.
     * The caller supplies platform services and `SecureRandom`.
     * `CLI.buildLayer` supplies both and resolves paths.
     */
    static layer(options: {
        readonly snapshotPath: string;
        readonly cachePath: string;
        readonly snapshotIdentity: string;
    }) {
        return Layer.effect(
            this,
            makeTestRepository(options).pipe(
                Effect.map(({repository}) => repository),
            ),
        );
    }

    /** Use separate in-memory stores and platform services for isolated tests. */
    static readonly TestLayer = Layer.effectContext(
        Effect.gen(function* () {
            const stores = yield* makeTestRepository({
                snapshotPath: ':memory:',
                cachePath: ':memory:',
                snapshotIdentity: 'test',
            });
            return Context.make(TestRepository, stores.repository).pipe(
                Context.add(SqlClient.SqlClient, stores.cache),
                Context.add(TestRepositoryStorage, {snapshot: stores.snapshot}),
            );
        }),
    ).pipe(Layer.provide([NodeServices.layer, NodeCrypto.layerSecureRandom]));
}
