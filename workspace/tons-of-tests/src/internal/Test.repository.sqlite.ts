import * as Sqlite from '@effect/sql-sqlite-node';
import {
    Array as A,
    Context,
    Effect,
    Exit,
    FileSystem,
    Layer,
    Option,
    Path,
    Ref,
    Schema,
    Scope,
    Semaphore,
    Stream,
    TxReentrantLock,
} from 'effect';
import {SecureRandom} from 'effect/crypto';
import {SqlClient} from 'effect/sql';
import type {PlatformError} from 'effect/PlatformError';

import {LabelSchema} from '../Label.js';
import type {TestResult, TestResultOf} from '../Test.js';
import type {
    TestRepositoryShape,
    TestResultSchemas,
} from '../Test.repository.js';
import {TestRun} from '../TestRun.js';
import {
    type RepositoryError,
    RepositoryPathConflict,
    TestRunDuplicate,
    TestRunIncomplete,
    TestRunMismatch,
    TestRunNotFound,
    TestRunReplaced,
} from '../RepositoryError.js';
import {
    checkFormat,
    initializeSchema,
    tables,
} from './test-repository-schema.js';
import {makeResultCodec, stringifyJson} from './Test.serialization.js';

export {tables} from './test-repository-schema.js';

export class TestRepositoryStorage extends Context.Service<
    TestRepositoryStorage,
    {readonly snapshot: Effect.Effect<SqlClient.SqlClient, RepositoryError>}
>()('@creative-introvert/tons-of-tests/internal/TestRepositoryStorage') {}

export const TestResultStorage = Schema.Struct({
    id: Schema.String,
    caseHash: Schema.String,
    evaluation: Schema.String,
    input: Schema.fromJsonString(Schema.Json),
    actual: Schema.fromJsonString(Schema.Json),
    expected: Schema.fromJsonString(Schema.Json),
    label: LabelSchema,
    measure: Schema.NullOr(Schema.Finite),
});
const StoredResult = Schema.Struct({
    ...TestResultStorage.fields,
    input: Schema.String,
    actual: Schema.String,
    expected: Schema.String,
    caseIndex: Schema.Int,
    evaluationIndex: Schema.Int,
    tags: Schema.fromJsonString(Schema.Array(Schema.String)),
});
const RawResult = StoredResult.mapFields(fields => ({
    ...fields,
    tags: Schema.String,
}));
const StoredRun = Schema.Union([
    TestRun.members[0].pipe(Schema.fieldsAssign({executionId: Schema.String})),
    TestRun.members[1].pipe(Schema.fieldsAssign({executionId: Schema.String})),
]);
const encodeResult = Schema.encodeEffect(StoredResult);
const decodeRows = Schema.decodeUnknownEffect(Schema.Array(StoredResult));
const decodeRawRows = Schema.decodeUnknownEffect(Schema.Array(RawResult));
const decodeRuns = Schema.decodeUnknownEffect(Schema.Array(TestRun));
const decodeStoredRuns = Schema.decodeUnknownEffect(Schema.Array(StoredRun));
const decodeListedRuns = Schema.decodeUnknownEffect(
    Schema.Array(
        TestRun.members[1].pipe(
            Schema.fieldsAssign({isBaseline: Schema.Literals([0, 1])}),
        ),
    ),
);
const decodeVariantBaselines = Schema.decodeUnknownEffect(
    Schema.Array(
        Schema.Struct({
            variant: Schema.String,
            id: Schema.NullOr(Schema.Int),
            suite: Schema.NullOr(Schema.String),
            state: Schema.NullOr(Schema.Literal('Complete')),
        }),
    ),
);
const decodeRunLimit = Schema.decodeUnknownEffect(
    Schema.Int.check(Schema.isBetween({minimum: 1, maximum: 100})),
);

const openClient = (options: Sqlite.SqliteClient.SqliteClientConfig) =>
    Layer.build(Sqlite.SqliteClient.layer(options)).pipe(
        Effect.map(Context.get(SqlClient.SqlClient)),
    );

type PageCursor = Pick<TestResult, 'caseIndex' | 'id'> & {
    readonly evaluationIndex: number;
};

type Options = {
    readonly snapshotPath: string;
    readonly cachePath: string;
    readonly snapshotIdentity: string;
};

export const makeTestRepository = Effect.fnUntraced(function* (
    options: Options,
) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const secureRandom = yield* SecureRandom.SecureRandom;
    const lifetime = yield* Effect.scope;
    const memoryLock = yield* TxReentrantLock.make();
    const snapshotLock = yield* Semaphore.make(1);
    const snapshotMemory = yield* Ref.make(Option.none<SqlClient.SqlClient>());

    const canonicalPath = (
        filename: string,
    ): Effect.Effect<string, PlatformError> =>
        fs.realPath(filename).pipe(
            Effect.catchTag('PlatformError', error => {
                if (error.reason._tag !== 'NotFound') return Effect.fail(error);
                const parent = path.dirname(filename);
                if (parent === filename) return Effect.fail(error);
                return Effect.gen(function* () {
                    const link = yield* fs.readLink(filename).pipe(
                        Effect.asSome,
                        Effect.catchReason(
                            'PlatformError',
                            'NotFound',
                            () => Effect.succeedNone,
                        ),
                    );
                    return Option.isSome(link)
                        ? yield* canonicalPath(path.resolve(parent, link.value))
                        : path.join(
                              yield* canonicalPath(parent),
                              path.basename(filename),
                          );
                });
            }),
        );

    if (
        options.snapshotPath !== ':memory:' &&
        options.cachePath !== ':memory:'
    ) {
        const [snapshotFile, cacheFile] = yield* Effect.all([
            canonicalPath(options.snapshotPath),
            canonicalPath(options.cachePath),
        ]);
        const [snapshotInfo, cacheInfo] = yield* Effect.forEach(
            [snapshotFile, cacheFile],
            filename =>
                fs.stat(filename).pipe(
                    Effect.asSome,
                    Effect.catchReason(
                        'PlatformError',
                        'NotFound',
                        () => Effect.succeedNone,
                    ),
                ),
        );
        const sameInode =
            Option.isSome(snapshotInfo) &&
            Option.isSome(cacheInfo) &&
            snapshotInfo.value.dev === cacheInfo.value.dev &&
            Option.isSome(snapshotInfo.value.ino) &&
            Option.isSome(cacheInfo.value.ino) &&
            snapshotInfo.value.ino.value === cacheInfo.value.ino.value;
        if (snapshotFile === cacheFile || sameInode) {
            return yield* new RepositoryPathConflict({
                snapshotPath: options.snapshotPath,
                cachePath: options.cachePath,
            });
        }
    }

    let initializeCache = options.cachePath === ':memory:';
    if (options.cachePath !== ':memory:') {
        yield* fs.makeDirectory(path.dirname(options.cachePath), {
            recursive: true,
        });
        initializeCache = !(yield* fs.exists(options.cachePath));
        if (!initializeCache) {
            const compatible = yield* Effect.scoped(
                Effect.gen(function* () {
                    const sql = yield* openClient({
                        filename: options.cachePath,
                        readonly: true,
                        disableWAL: true,
                    });
                    yield* checkFormat(sql, 'cache', options.cachePath);
                    return true;
                }),
            ).pipe(
                Effect.catchTag('RepositoryFormatError', () =>
                    Effect.succeed(false),
                ),
            );
            if (!compatible) {
                for (const suffix of ['', '-wal', '-shm']) {
                    yield* fs.remove(`${options.cachePath}${suffix}`, {
                        force: true,
                    });
                }
                initializeCache = true;
            }
        }
    }
    const cache = yield* openClient({filename: options.cachePath});
    yield* cache`PRAGMA foreign_keys = ON;`;
    if (initializeCache)
        yield* initializeSchema(cache, 'cache', options.cachePath);

    const getMemorySnapshot = snapshotLock.withPermit(
        Effect.gen(function* () {
            const existing = yield* Ref.get(snapshotMemory);
            if (Option.isSome(existing)) return existing.value;
            const sql = yield* Scope.provide(
                openClient({filename: ':memory:', disableWAL: true}),
                lifetime,
            );
            yield* sql`PRAGMA foreign_keys = ON;`;
            yield* initializeSchema(sql, 'snapshot', ':memory:');
            yield* Ref.set(snapshotMemory, Option.some(sql));
            return sql;
        }),
    );

    const snapshotReader = Effect.gen(function* () {
        if (options.snapshotPath === ':memory:')
            return yield* Ref.get(snapshotMemory);
        if (!(yield* fs.exists(options.snapshotPath)))
            return Option.none<SqlClient.SqlClient>();
        const sql = yield* openClient({
            filename: options.snapshotPath,
            readonly: true,
            disableWAL: true,
        });
        yield* checkFormat(sql, 'snapshot', options.snapshotPath);
        return Option.some(sql);
    });

    const withSnapshot = <A, E, R>(
        empty: A,
        use: (sql: SqlClient.SqlClient) => Effect.Effect<A, E, R>,
    ) =>
        Effect.scoped(
            Effect.gen(function* () {
                const sql = yield* snapshotReader;
                return Option.isSome(sql) ? yield* use(sql.value) : empty;
            }),
        );

    const cacheReader = Effect.gen(function* () {
        if (options.cachePath === ':memory:') {
            // A memory store has one connection. Block writes to cached runs while
            // readers page through them; temporary statistics remain writable.
            yield* TxReentrantLock.readLock(memoryLock);
            return cache;
        }
        const sql = yield* openClient({
            filename: options.cachePath,
            readonly: true,
            disableWAL: true,
        });
        // Keep the selected rows stable until the scoped connection closes,
        // including when reading is interrupted.
        yield* sql`BEGIN;`;
        return sql;
    });

    const writeCache = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        options.cachePath === ':memory:'
            ? TxReentrantLock.withWriteLock(
                  memoryLock,
                  cache.withTransaction(effect),
              )
            : cache.withTransaction(effect);

    const readRun = Effect.fnUntraced(function* (
        sql: SqlClient.SqlClient,
        run: Pick<TestRun, 'store' | 'id'>,
    ) {
        return A.head(
            yield* decodeRuns(
                yield* sql`
            SELECT *, ${run.store} AS store FROM ${sql(tables.testRuns)}
            WHERE id = ${run.id}
                AND ${run.store === 'cache' ? sql`snapshotIdentity = ${options.snapshotIdentity}` : sql`1 = 1`};
        `,
            ),
        );
    });

    const getTestRun: TestRepositoryShape['getTestRun'] = run =>
        run.store === 'cache'
            ? readRun(cache, run)
            : withSnapshot(Option.none<TestRun>(), sql => readRun(sql, run));

    const isSameRun = (run: TestRun, found: TestRun) =>
        found.suite === run.suite && found.variant === run.variant;

    /** Explains why the store does not hold `run` as the caller described it. */
    const runMissing = (run: TestRun, found: Option.Option<TestRun>) =>
        run.store === 'cache'
            ? new TestRunReplaced({
                  suite: run.suite,
                  variant: run.variant,
                  runId: run.id,
              })
            : Option.isNone(found)
              ? new TestRunNotFound({runId: run.id, store: run.store})
              : new TestRunMismatch({
                    runId: run.id,
                    suite: run.suite,
                    variant: run.variant,
                    foundSuite: found.value.suite,
                    foundVariant: found.value.variant,
                });

    const requireRun = Effect.fnUntraced(function* (
        sql: SqlClient.SqlClient,
        run: TestRun,
    ) {
        const found = yield* readRun(sql, run);
        if (Option.isSome(found) && isSameRun(run, found.value))
            return found.value;
        return yield* runMissing(run, found);
    });

    const writeRows = Effect.fnUntraced(function* (
        sql: SqlClient.SqlClient,
        runId: number,
        rows: ReadonlyArray<typeof RawResult.Type>,
    ) {
        if (!A.isReadonlyArrayNonEmpty(rows)) return;
        yield* sql`
            INSERT INTO ${sql(tables.testResults)} ${sql.insert(
                A.map(rows, row => ({
                    id: row.id,
                    caseHash: row.caseHash,
                    evaluation: row.evaluation,
                    input: row.input,
                    actual: row.actual,
                    expected: row.expected,
                    label: row.label,
                    measure: row.measure,
                })),
            )} ON CONFLICT(id) DO NOTHING;
        `;
        yield* sql`
            INSERT INTO ${sql(tables.testRunResults)} ${sql.insert(
                A.map(rows, row => ({
                    testRun: runId,
                    testResult: row.id,
                    caseIndex: row.caseIndex,
                    evaluationIndex: row.evaluationIndex,
                    tags: row.tags,
                })),
            )} ON CONFLICT(testRun, testResult) DO UPDATE SET
                caseIndex = excluded.caseIndex,
                evaluationIndex = excluded.evaluationIndex, tags = excluded.tags;
        `;
    });

    const insertTestResults = Effect.fnUntraced(function* <I>(
        results: ReadonlyArray<TestResult<I>>,
        run: TestRun,
        suite: TestResultSchemas<I>,
    ) {
        if (run.store !== 'cache') {
            return yield* Effect.die(
                new Error(
                    `${run.suite} / ${run.variant}: run ${run.id} is a snapshot. Only cached runs in state Running accept results.`,
                ),
            );
        }
        const codec = makeResultCodec(suite, run.suite);
        const evaluationIndexes = new Map(
            Object.keys(suite.evaluations).map((name, index) => [name, index]),
        );
        // Fifty rows keep every statement below SQLite's 999-parameter minimum.
        for (
            let offset = 0;
            offset < Math.max(1, results.length);
            offset += 50
        ) {
            const encoded = yield* Effect.forEach(
                results.slice(offset, offset + 50),
                Effect.fnUntraced(function* (result) {
                    const encoded = yield* codec.encode(result);
                    return yield* encodeResult({
                        ...encoded,
                        input: stringifyJson(encoded.input),
                        actual: stringifyJson(encoded.actual),
                        expected: stringifyJson(encoded.expected),
                        measure: encoded.measure ?? null,
                        // `encode` dies for evaluations the suite does not define.
                        evaluationIndex:
                            evaluationIndexes.get(result.evaluation) ?? -1,
                    });
                }),
            );
            yield* writeCache(
                Effect.gen(function* () {
                    const saved = yield* requireRun(cache, run);
                    if (saved.state !== 'Running') {
                        return yield* Effect.die(
                            new Error(
                                `${run.suite} / ${run.variant}: cached run ${run.id} is ${saved.state}. Only runs in state Running accept results.`,
                            ),
                        );
                    }
                    yield* writeRows(cache, run.id, encoded);
                }),
            );
        }
    });

    const readResultPage = (
        sql: SqlClient.SqlClient,
        runId: number,
        after: PageCursor | undefined,
        matching?: ReadonlyArray<Pick<TestResult, 'caseHash' | 'evaluation'>>,
        limit = 100,
    ) => {
        const filter =
            matching === undefined
                ? sql`1 = 1`
                : matching.length === 0
                  ? sql`1 = 0`
                  : sql.or(
                        matching.map(
                            match =>
                                sql`res.caseHash = ${match.caseHash} AND res.evaluation = ${match.evaluation}`,
                        ),
                    );
        // CROSS JOIN makes matching batches use the case/evaluation index first.
        const from =
            matching === undefined
                ? sql`${sql(tables.testRunResults)} runres JOIN ${sql(tables.testResults)} res ON res.id = runres.testResult`
                : sql`${sql(tables.testResults)} res CROSS JOIN ${sql(tables.testRunResults)} runres ON res.id = runres.testResult`;
        return sql`
            SELECT res.id, res.caseHash, res.evaluation, runres.caseIndex,
                runres.evaluationIndex, res.input, res.actual, res.expected, res.label,
                res.measure, runres.tags
            FROM ${from}
            WHERE runres.testRun = ${runId} AND ${filter}
                AND ${
                    after === undefined
                        ? sql`1 = 1`
                        : sql`
                    (runres.caseIndex, runres.evaluationIndex, runres.testResult) >
                    (${after.caseIndex}, ${after.evaluationIndex}, ${after.id})`
                }
            ORDER BY runres.caseIndex, runres.evaluationIndex, runres.testResult LIMIT ${limit};
        `;
    };

    const getTestResultsStream = <
        I,
        V extends TestResultSchemas['evaluations'],
    >(
        run: TestRun,
        suite: TestResultSchemas<I, V>,
        matching?: ReadonlyArray<Pick<TestResult, 'caseHash' | 'evaluation'>>,
    ): Stream.Stream<TestResultOf<I, V>, RepositoryError> => {
        if (matching !== undefined && matching.length > 50)
            return Stream.die(
                new Error(
                    'Match at most 50 pairs of case and evaluation per query.',
                ),
            );
        const codec = makeResultCodec(suite, run.suite);
        return Stream.unwrap(
            Effect.gen(function* () {
                const selected =
                    run.store === 'cache'
                        ? Option.some(yield* cacheReader)
                        : yield* snapshotReader;
                // Only a missing snapshot file has no reader.
                if (Option.isNone(selected))
                    return yield* runMissing(run, Option.none());
                const sql = selected.value;
                yield* requireRun(sql, run);
                return Stream.paginate(
                    undefined,
                    Effect.fnUntraced(function* (
                        after: PageCursor | undefined,
                    ) {
                        const rows = yield* decodeRows(
                            yield* readResultPage(sql, run.id, after, matching),
                        );
                        const decoded = yield* Effect.forEach(
                            rows,
                            ({evaluationIndex: _, measure, ...row}) =>
                                codec
                                    .decode(
                                        measure === null
                                            ? row
                                            : {...row, measure},
                                        run,
                                    )
                                    // The codec picks each result's schemas by its
                                    // evaluation, so the value has that evaluation's types.
                                    .pipe(
                                        Effect.map(
                                            result =>
                                                result as TestResultOf<I, V>,
                                        ),
                                    ),
                        );
                        return [
                            decoded,
                            rows.length < 100
                                ? Option.none()
                                : Option.some(rows[rows.length - 1]),
                        ] as const;
                    }),
                );
            }),
        );
    };

    const getLatestTestRun: TestRepositoryShape['getLatestTestRun'] =
        Effect.fnUntraced(function* ({suite, variant}) {
            return A.head(
                yield* decodeRuns(
                    yield* cache`
            SELECT *, 'cache' AS store FROM ${cache(tables.testRuns)}
            WHERE snapshotIdentity = ${options.snapshotIdentity} AND suite = ${suite} AND variant = ${variant}
            ORDER BY id DESC LIMIT 1;
        `,
                ),
            );
        });

    const getBaselineTestRun: TestRepositoryShape['getBaselineTestRun'] = ({
        suite,
        variant,
    }) =>
        withSnapshot(
            Option.none<TestRun>(),
            Effect.fnUntraced(function* (sql) {
                return A.head(
                    yield* decodeRuns(
                        yield* sql`
                SELECT run.*, 'snapshot' AS store FROM ${sql(tables.testBaselines)} baseline
                JOIN ${sql(tables.testRuns)} run ON run.id = baseline.testRun
                WHERE baseline.suite = ${suite} AND baseline.variant = ${variant};
            `,
                    ),
                );
            }),
        );

    const createTestRun = Effect.fnUntraced(function* (input: {
        suite: string;
        variant: string;
    }) {
        const executionId = yield* secureRandom.uuidV4();
        return yield* writeCache(
            Effect.gen(function* () {
                yield* cache`
                DELETE FROM ${cache(tables.testRuns)}
                WHERE snapshotIdentity = ${options.snapshotIdentity} AND suite = ${input.suite} AND variant = ${input.variant};
            `;
                yield* cache`
                DELETE FROM ${cache(tables.testResults)} WHERE NOT EXISTS (
                    SELECT 1 FROM ${cache(tables.testRunResults)} links WHERE links.testResult = ${cache(tables.testResults)}.id
                );
            `;
                const inserted = yield* decodeRuns(
                    yield* cache`
                INSERT INTO ${cache(tables.testRuns)} ${cache.insert({suite: input.suite, variant: input.variant, executionId, snapshotIdentity: options.snapshotIdentity, state: 'Running'})}
                RETURNING *, 'cache' AS store;
            `,
                );
                const created = A.head(inserted);
                if (Option.isNone(created)) {
                    return yield* Effect.die(
                        new Error(
                            `${input.suite} / ${input.variant}: SQLite returned no row for the new cached run.`,
                        ),
                    );
                }
                return created.value;
            }),
        );
    });

    const finishTestRun = (run: TestRun, state: 'Complete' | 'Failed') =>
        writeCache(
            Effect.gen(function* () {
                const updated = yield* decodeRuns(
                    yield* cache`
            UPDATE ${cache(tables.testRuns)} SET state = ${state}
            WHERE id = ${run.id} AND snapshotIdentity = ${options.snapshotIdentity} AND state = 'Running'
            RETURNING *, 'cache' AS store;
        `,
                );
                if (updated.length === 0)
                    return yield* runMissing(run, Option.none());
            }),
        );

    const withTestRun: TestRepositoryShape['withTestRun'] = (input, execute) =>
        Effect.acquireUseRelease(
            createTestRun(input),
            run =>
                Effect.suspend(() => execute(run)).pipe(
                    Effect.map(value => ({run, value})),
                ),
            (run, exit) =>
                finishTestRun(
                    run,
                    Exit.isSuccess(exit) ? 'Complete' : 'Failed',
                ),
        ).pipe(
            Effect.map(({run, value}) => ({
                run: TestRun.make({...run, state: 'Complete'}),
                value,
            })),
        );

    const snapshotWriter = Effect.gen(function* () {
        if (options.snapshotPath === ':memory:')
            return yield* getMemorySnapshot;
        const exists = yield* fs.exists(options.snapshotPath);
        if (exists) {
            yield* Effect.scoped(
                Effect.gen(function* () {
                    const sql = yield* openClient({
                        filename: options.snapshotPath,
                        readonly: true,
                        disableWAL: true,
                    });
                    yield* checkFormat(sql, 'snapshot', options.snapshotPath);
                }),
            );
        } else {
            yield* fs.makeDirectory(path.dirname(options.snapshotPath), {
                recursive: true,
            });
        }
        const sql = yield* openClient({
            filename: options.snapshotPath,
            disableWAL: true,
        });
        if (exists) yield* checkFormat(sql, 'snapshot', options.snapshotPath);
        else yield* initializeSchema(sql, 'snapshot', options.snapshotPath);
        yield* sql`PRAGMA journal_mode = DELETE;`;
        yield* sql`PRAGMA foreign_keys = ON;`;
        return sql;
    });

    const commitTestRuns: TestRepositoryShape['commitTestRuns'] = runs =>
        Effect.scoped(
            Effect.gen(function* () {
                if (runs.length === 0) return [];
                const selectedVariants = new Set<string>();
                for (const run of runs) {
                    const key = JSON.stringify([run.suite, run.variant]);
                    if (selectedVariants.has(key))
                        return yield* new TestRunDuplicate({
                            suite: run.suite,
                            variant: run.variant,
                        });
                    selectedVariants.add(key);
                }
                const reader = runs.some(run => run.store === 'cache')
                    ? yield* cacheReader
                    : undefined;
                // Check every selected run before opening a writer, so a missing or
                // incomplete cached run cannot create a snapshot file.
                const selected = yield* Effect.forEach(runs, run =>
                    Effect.gen(function* () {
                        const found =
                            run.store === 'cache' && reader !== undefined
                                ? yield* readRun(reader, run)
                                : yield* getTestRun(run);
                        if (
                            Option.isNone(found) ||
                            !isSameRun(run, found.value)
                        )
                            return yield* runMissing(run, found);
                        const saved = found.value;
                        if (saved.state !== 'Complete')
                            return yield* new TestRunIncomplete({
                                suite: saved.suite,
                                runId: saved.id,
                                variant: saved.variant,
                                state: saved.state,
                            });
                        if (saved.store === 'snapshot' || reader === undefined)
                            return {run: saved, executionId: undefined};
                        const stored = yield* decodeStoredRuns(
                            yield* reader`
                SELECT *, 'cache' AS store FROM ${reader(tables.testRuns)}
                WHERE id = ${saved.id} AND snapshotIdentity = ${options.snapshotIdentity};
            `,
                        );
                        return {run: saved, executionId: stored[0].executionId};
                    }),
                );
                const sql = yield* snapshotWriter;
                return yield* sql.withTransaction(
                    Effect.forEach(selected, ({run, executionId}) =>
                        Effect.gen(function* () {
                            let snapshot: TestRun;
                            if (run.store === 'snapshot') {
                                snapshot = yield* requireRun(sql, run);
                            } else {
                                const existing = yield* decodeRuns(
                                    yield* sql`
                    SELECT *, 'snapshot' AS store FROM ${sql(tables.testRuns)} WHERE executionId = ${executionId};
                `,
                                );
                                if (existing.length > 0) {
                                    snapshot = existing[0];
                                } else {
                                    const inserted = yield* decodeRuns(
                                        yield* sql`
                        INSERT INTO ${sql(tables.testRuns)} ${sql.insert({
                            suite: run.suite,
                            variant: run.variant,
                            executionId,
                            snapshotIdentity: options.snapshotIdentity,
                            state: 'Complete',
                        })} RETURNING *, 'snapshot' AS store;
                    `,
                                    );
                                    snapshot = inserted[0];
                                    let after: PageCursor | undefined;
                                    if (reader !== undefined) {
                                        while (true) {
                                            const rows = yield* decodeRawRows(
                                                yield* readResultPage(
                                                    reader,
                                                    run.id,
                                                    after,
                                                    undefined,
                                                    50,
                                                ),
                                            );
                                            yield* writeRows(
                                                sql,
                                                snapshot.id,
                                                rows,
                                            );
                                            if (rows.length < 50) break;
                                            after = rows[rows.length - 1];
                                        }
                                    }
                                }
                            }
                            yield* sql`
                INSERT INTO ${sql(tables.testBaselines)} ${sql.insert({suite: snapshot.suite, variant: snapshot.variant, testRun: snapshot.id})}
                ON CONFLICT(suite, variant) DO UPDATE SET testRun = excluded.testRun;
            `;
                            return snapshot;
                        }),
                    ),
                );
            }),
        );

    const listTestRuns: TestRepositoryShape['listTestRuns'] = Effect.fnUntraced(
        function* ({suite, variant, before, limit}) {
            const parsedLimit = yield* decodeRunLimit(limit);
            return yield* withSnapshot<
                ReadonlyArray<TestRun & {readonly isBaseline: boolean}>,
                RepositoryError,
                never
            >(
                [],
                Effect.fnUntraced(function* (sql) {
                    const rows = yield* decodeListedRuns(
                        yield* sql`
                SELECT run.*, 'snapshot' AS store, EXISTS (
                    SELECT 1 FROM ${sql(tables.testBaselines)} baseline
                    WHERE baseline.suite = run.suite AND baseline.variant = run.variant AND baseline.testRun = run.id
                ) AS isBaseline FROM ${sql(tables.testRuns)} run
                WHERE run.suite = ${suite}
                    AND ${variant === undefined ? sql`1 = 1` : sql`run.variant = ${variant}`}
                    AND ${before === undefined ? sql`1 = 1` : sql`run.id < ${before}`}
                ORDER BY run.id DESC LIMIT ${parsedLimit};
            `,
                    );
                    return rows.map(({isBaseline, ...run}) => ({
                        ...run,
                        isBaseline: isBaseline === 1,
                    }));
                }),
            );
        },
    );

    const listVariantBaselines: TestRepositoryShape['listVariantBaselines'] =
        suite =>
            withSnapshot<
                ReadonlyArray<{
                    variant: string;
                    baseline: Option.Option<TestRun>;
                }>,
                RepositoryError,
                never
            >(
                [],
                Effect.fnUntraced(function* (sql) {
                    const rows = yield* decodeVariantBaselines(
                        yield* sql`
            SELECT variants.variant, run.id, run.suite, run.state FROM (
                SELECT DISTINCT variant FROM ${sql(tables.testRuns)} WHERE suite = ${suite}
            ) variants LEFT JOIN ${sql(tables.testBaselines)} baseline
                ON baseline.suite = ${suite} AND baseline.variant = variants.variant
            LEFT JOIN ${sql(tables.testRuns)} run ON run.id = baseline.testRun ORDER BY variants.variant;
        `,
                    );
                    return rows.map(({variant, id, suite}) => ({
                        variant,
                        baseline:
                            id === null || suite === null
                                ? Option.none<TestRun>()
                                : Option.some(
                                      TestRun.make({
                                          id,
                                          suite,
                                          variant,
                                          store: 'snapshot',
                                          state: 'Complete',
                                      }),
                                  ),
                    }));
                }),
            );

    const repository = {
        commitTestRuns,
        getTestRun,
        getLatestTestRun,
        getBaselineTestRun,
        listTestRuns,
        listVariantBaselines,
        getTestResultsStream,
        withTestRun,
        insertTestResult: (result, run, suite) =>
            insertTestResults([result], run, suite),
        insertTestResults,
    } satisfies TestRepositoryShape;
    return {repository, cache, snapshot: getMemorySnapshot};
});
