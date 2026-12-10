import {createHash} from 'node:crypto';
import {Effect, Option, pipe, Schema, Stream} from 'effect';

import type {
    CheckEvaluations,
    Evaluations,
    EvaluationsBound,
    EvaluationsError,
    EvaluationsServices,
    EvaluationStats,
    GroupBy,
    InferTestSuite,
    Program,
    ResultGroup,
    SelectedProgram,
    TestCase,
    TestResult,
    TestResultComparison,
    TestResultOf,
    TestSuite,
    TestSuiteError,
    TestSuitePrograms,
    TestSuiteServices,
} from '../Test.js';
import {
    TestRepository,
    type TestRepositoryShape,
    type TestResultSchemas,
    type TestRun,
} from '../Test.repository.js';
import {
    type RepositoryError,
    TestRunIncomplete,
    TestRunNotFound,
    TestRunReplaced,
    TestVariantNotFound,
    TestVariantRequired,
} from '../RepositoryError.js';
import type {TestValueChanged, TestValueError} from '../TestValueError.js';
import {NEUTRAL, type Valence} from '../Valence.js';
import {
    makeResultCodec,
    makeValueCodec,
    stringifyJson,
} from './Test.serialization.js';

/** Hash already encoded JSON. Object key order does not affect identity. */
export const makeSha256 = (input: Schema.Json): string =>
    createHash('sha256').update(stringifyJson(input)).digest('hex');

/** Identifies one evaluation's result within its original test case. */
export const resultKey = ({
    caseHash,
    evaluation,
}: Pick<TestResult, 'caseHash' | 'evaluation'>): string =>
    JSON.stringify([caseHash, evaluation]);

const findEvaluationsProblem = (evaluations: unknown): string | undefined => {
    if (
        evaluations === null ||
        typeof evaluations !== 'object' ||
        Array.isArray(evaluations)
    ) {
        return 'evaluations must be a record of evaluations';
    }
    const entries = Object.entries(evaluations as EvaluationsBound);
    if (entries.length === 0) return 'define at least one evaluation';
    for (const [name, {unit, description, aggregates}] of entries) {
        if (name.length === 0) return 'evaluation names must be non-empty';
        const evaluation = JSON.stringify(name);
        // `--evaluations` separates names with commas.
        if (name.includes(',')) {
            return `evaluation ${evaluation} must not contain a comma`;
        }
        // An empty unit would print a stray space after every value.
        if (unit === '') return `evaluation ${evaluation} has an empty unit`;
        if (description === '') {
            return `evaluation ${evaluation} has an empty description`;
        }
        if (!Array.isArray(aggregates) || aggregates.length === 0) {
            return `evaluation ${evaluation} must define at least one aggregate`;
        }
        const names = new Set<string>();
        const labelValences = new Map<string, Valence>();
        for (const aggregate of aggregates) {
            if (aggregate.name.length === 0) {
                return `evaluation ${evaluation} has an aggregate without a name`;
            }
            if (names.has(aggregate.name)) {
                return `evaluation ${evaluation} uses aggregate name ${JSON.stringify(aggregate.name)} twice`;
            }
            names.add(aggregate.name);
            if (aggregate.unit === '') {
                return `evaluation ${evaluation} has aggregate ${JSON.stringify(aggregate.name)} with an empty unit`;
            }
            if (aggregate.description === '') {
                return `evaluation ${evaluation} has aggregate ${JSON.stringify(aggregate.name)} with an empty description`;
            }
            if (
                aggregate.label === undefined ||
                aggregate.valence === undefined
            )
                continue;
            const seen = labelValences.get(aggregate.label);
            if (seen !== undefined && seen !== aggregate.valence) {
                return `evaluation ${evaluation} gives label ${JSON.stringify(aggregate.label)} two valences`;
            }
            labelValences.set(aggregate.label, aggregate.valence);
        }
    }
    return undefined;
};

/** Dies with an `Error` that names the suite and the problem. */
const checkEvaluations = (suite: {
    readonly name: string;
    readonly evaluations: EvaluationsBound;
}): Effect.Effect<void> =>
    Effect.suspend(() => {
        const problem = findEvaluationsProblem(suite.evaluations);
        return problem === undefined
            ? Effect.void
            : Effect.die(new Error(`${suite.name}: ${problem}`));
    });

const test = Effect.fnUntraced(function* <I, O, T, E, R>({
    testCase: {input, expected, tags = [], caseIndex},
    caseHash,
    program,
    evaluations,
    roundTripResult,
}: {
    testCase: TestCase<I, T> & {caseIndex: number};
    caseHash: string;
    program: Program<I, O, E, R>;
    evaluations: Evaluations<O, T, E, R>;
    roundTripResult: ReturnType<typeof makeResultCodec<I>>['roundTrip'];
}) {
    const output = yield* program(input);
    const results: TestResult<I>[] = [];
    for (const [evaluation, {evaluate}] of Object.entries(evaluations)) {
        const evaluated = yield* evaluate(output, expected);
        // Emit the detached copies, so later evaluations cannot change a result after hashing.
        const {encoded, detached} = yield* roundTripResult({
            caseHash,
            evaluation,
            caseIndex,
            label: evaluated.label,
            ...(evaluated.measure === undefined
                ? {}
                : {measure: evaluated.measure}),
            input,
            actual: evaluated.actual,
            expected: evaluated.expected,
            tags,
        });
        // The case index and tags do not change result identity.
        results.push({
            ...detached,
            id: makeSha256({
                caseHash,
                evaluation,
                label: encoded.label,
                input: encoded.input,
                actual: encoded.actual,
                expected: encoded.expected,
                ...(encoded.measure === undefined
                    ? {}
                    : {measure: encoded.measure}),
            }),
        });
    }
    return results;
});

export function selectVariant<
    S extends {name: string} & TestSuitePrograms<
        never,
        unknown,
        unknown,
        unknown
    >,
>(
    suite: S,
    variant?: string,
): Effect.Effect<
    {name: string; program: SelectedProgram<S>},
    TestVariantRequired | TestVariantNotFound
>;
export function selectVariant(
    suite: {name: string} & TestSuitePrograms<never, unknown, unknown, unknown>,
    variant?: string,
) {
    const suiteName = suite.name;
    return Effect.suspend(
        (): Effect.Effect<
            {name: string; program: Program<never, unknown, unknown, unknown>},
            TestVariantRequired | TestVariantNotFound
        > => {
            if (
                Object.hasOwn(suite, 'program') ===
                Object.hasOwn(suite, 'variants')
            ) {
                return Effect.die(
                    new Error(
                        `${suite.name}: define exactly one of program and variants`,
                    ),
                );
            }
            if (suite.program !== undefined) {
                if (typeof suite.program !== 'function') {
                    return Effect.die(
                        new Error(`${suiteName}: program must be a function`),
                    );
                }
                return variant === undefined || variant === 'default'
                    ? Effect.succeed({name: 'default', program: suite.program})
                    : Effect.fail(
                          new TestVariantNotFound({
                              suite: suite.name,
                              variant,
                              variants: ['default'],
                          }),
                      );
            }
            if (
                suite.variants === undefined ||
                suite.variants === null ||
                typeof suite.variants !== 'object' ||
                Array.isArray(suite.variants)
            ) {
                return Effect.die(
                    new Error(
                        `${suite.name}: variants must be a map of programs`,
                    ),
                );
            }
            for (const [name, definition] of Object.entries(suite.variants)) {
                if (
                    name.length === 0 ||
                    name.includes(',') ||
                    name.startsWith('run:')
                ) {
                    return Effect.die(
                        new Error(
                            `${suite.name}: invalid variant ID ${JSON.stringify(name)}`,
                        ),
                    );
                }
                if (
                    definition === null ||
                    typeof definition !== 'object' ||
                    typeof definition.program !== 'function'
                ) {
                    return Effect.die(
                        new Error(
                            `${suite.name}: variant ${JSON.stringify(name)} must define a program`,
                        ),
                    );
                }
            }
            const variants = Object.keys(suite.variants);
            if (variant === undefined) {
                return Effect.fail(
                    new TestVariantRequired({
                        suite: suite.name,
                        variants,
                    }),
                );
            }
            return Object.hasOwn(suite.variants, variant)
                ? Effect.succeed({
                      name: variant,
                      program: suite.variants[variant].program,
                  })
                : Effect.fail(
                      new TestVariantNotFound({
                          suite: suite.name,
                          variant,
                          variants,
                      }),
                  );
        },
    );
}

export function execute<I, O, T, V extends EvaluationsBound, S = never>(
    suite: TestSuite<I, O, T, unknown, unknown, CheckEvaluations<O, T, V>> &
        InferTestSuite<S>,
    options?: {variant?: string | undefined; concurrency?: number | undefined},
): Stream.Stream<
    TestResultOf<I, V>,
    | TestSuiteError<S>
    | EvaluationsError<V>
    | TestValueError
    | TestValueChanged
    | TestVariantRequired
    | TestVariantNotFound,
    TestSuiteServices<S> | EvaluationsServices<V>
>;
export function execute<I, O, T>(
    suite: TestSuite<
        I,
        O,
        T,
        unknown,
        unknown,
        Evaluations<O, T, unknown, unknown>
    >,
    options: {
        variant?: string | undefined;
        concurrency?: number | undefined;
    } = {},
) {
    return executeSuite(suite, options);
}

const executeSuite = <I, O, T, E, R>(
    suite: TestSuite<I, O, T, E, R, Evaluations<O, T, E, R>>,
    {
        variant,
        concurrency = 1,
    }: {variant?: string | undefined; concurrency?: number | undefined},
): Stream.Stream<
    TestResult<I>,
    | E
    | TestValueError
    | TestValueChanged
    | TestVariantRequired
    | TestVariantNotFound,
    R
> => {
    const {testCases, evaluations, schemas} = suite;
    const inputCodec = makeValueCodec(schemas.testCase.input);
    const expectedCodec = makeValueCodec(schemas.testCase.expected);
    const total = Stream.isStream(testCases) ? undefined : testCases.length;
    const testCases$ = Stream.isStream(testCases)
        ? testCases
        : Stream.fromIterable(testCases);

    return Stream.unwrap(
        Effect.gen(function* () {
            yield* checkEvaluations(suite);
            const {program} = yield* selectVariant(suite, variant);
            const {roundTrip: roundTripResult} = makeResultCodec(
                suite,
                suite.name,
            );
            const seen = new Set<string>();
            return pipe(
                testCases$,
                Stream.zipWithIndex,
                Stream.mapEffect(
                    Effect.fnUntraced(function* ([testCase, caseIndex]) {
                        const context = {
                            suite: suite.name,
                            caseNumber: caseIndex + 1,
                        };
                        const input = yield* inputCodec.encode(testCase.input, {
                            ...context,
                            field: 'testCase.input',
                        });
                        const expected = yield* expectedCodec.encode(
                            testCase.expected,
                            {
                                ...context,
                                field: 'testCase.expected',
                            },
                        );
                        return {
                            testCase: {...testCase, caseIndex},
                            caseHash: makeSha256({input, expected}),
                        };
                    }),
                ),
                Stream.filterEffect(({testCase, caseHash}) => {
                    if (seen.has(caseHash)) {
                        return Effect.logWarning(
                            'Skipping duplicate test case.',
                            {
                                suite: suite.name,
                                caseHash,
                                caseNumber: testCase.caseIndex + 1,
                            },
                        ).pipe(Effect.as(false));
                    }
                    seen.add(caseHash);
                    return Effect.succeed(true);
                }),
                Stream.mapEffect(
                    ({testCase, caseHash}) =>
                        test({
                            testCase,
                            caseHash,
                            program,
                            evaluations,
                            roundTripResult,
                        }),
                    {
                        concurrency,
                        unordered: false,
                    },
                ),
                Stream.tap(testResults => {
                    const i = testResults[0].caseIndex + 1;
                    const stride =
                        total === undefined
                            ? 10
                            : Math.max(Math.floor(total * 0.05), 10);
                    const isMilestone =
                        i === 1 ||
                        i % stride === 0 ||
                        (total !== undefined && i === total);
                    if (!isMilestone) return Effect.void;

                    return Effect.logDebug(
                        total === undefined
                            ? `progress ${i}`
                            : `progress ${i}/${total}`,
                    );
                }),
                Stream.flattenIterable,
            );
        }),
    );
};

/** Groups of one result, besides `All`. Duplicate tags count once. */
const groupsOf = (
    tags: ReadonlyArray<string>,
    groupBy: GroupBy,
): ReadonlyArray<ResultGroup> => {
    if (tags.length === 0) return [{_tag: 'Untagged'}];
    const unique = [...new Set(tags)];
    return groupBy === 'tag'
        ? unique.map(tag => ({_tag: 'Tag', tag}))
        : [{_tag: 'TagSet', tags: unique.toSorted()}];
};

export const makeRunStats = <V extends EvaluationsBound, I = unknown>(
    suite: {
        readonly name: string;
        readonly evaluations: V;
    },
    {groupBy}: {readonly groupBy?: GroupBy | undefined} = {},
): Effect.Effect<{
    readonly add: (result: TestResultOf<I, V>) => void;
    readonly finish: () => ReadonlyArray<EvaluationStats>;
}> =>
    Effect.map(checkEvaluations(suite), () => {
        const setups = Object.entries(suite.evaluations).map(
            ([
                evaluation,
                {valence = NEUTRAL, unit, description, aggregates},
            ]) => ({
                evaluation,
                ...(description === undefined ? {} : {description}),
                aggregates: aggregates.map(aggregate => {
                    const aggregateUnit =
                        aggregate.unit === null
                            ? undefined
                            : (aggregate.unit ?? unit);
                    return {
                        stats: {
                            name: aggregate.name,
                            valence: aggregate.valence ?? valence,
                            ...(aggregate.description === undefined
                                ? {}
                                : {description: aggregate.description}),
                            format: (value: number) =>
                                aggregate.format(value, aggregateUnit),
                        },
                        start: () => aggregate.start(),
                    };
                }),
            }),
        );
        const startGroup = (group: ResultGroup) => {
            const evaluations = setups.map(({aggregates, ...setup}) => ({
                ...setup,
                cases: 0,
                aggregates: aggregates.map(({stats, start}) => ({
                    stats,
                    fold: start(),
                })),
            }));
            return {
                group,
                evaluations,
                byEvaluation: new Map(
                    evaluations.map(evaluation => [
                        evaluation.evaluation,
                        evaluation,
                    ]),
                ),
            };
        };
        type Group = ReturnType<typeof startGroup>;
        const step = (group: Group, result: TestResultOf<I, V>) => {
            const evaluation = group.byEvaluation.get(result.evaluation);
            if (evaluation === undefined) {
                throw new Error(
                    `${suite.name}: cannot aggregate a result of evaluation ${JSON.stringify(result.evaluation)}, which the suite does not define`,
                );
            }
            evaluation.cases++;
            for (const {fold} of evaluation.aggregates) fold.step(result);
        };
        const all = startGroup({_tag: 'All'});
        // Keyed by `JSON.stringify(group)`. A `Map` keeps the order of first appearance.
        const groups = new Map<string, Group>();
        return {
            add: result => {
                step(all, result);
                if (groupBy === undefined) return;
                for (const group of groupsOf(result.tags, groupBy)) {
                    const key = JSON.stringify(group);
                    let target = groups.get(key);
                    if (target === undefined) {
                        target = startGroup(group);
                        groups.set(key, target);
                    }
                    step(target, result);
                }
            },
            finish: () =>
                [all, ...groups.values()].flatMap(({group, evaluations}) =>
                    evaluations.map(({aggregates, ...evaluation}) => ({
                        ...evaluation,
                        group,
                        aggregates: aggregates.map(({stats, fold}) => ({
                            ...stats,
                            value: fold.finish(),
                        })),
                    })),
                ),
        };
    });

const requireComplete = Effect.fnUntraced(function* (
    repository: TestRepositoryShape,
    run: TestRun,
) {
    const saved = yield* repository.getTestRun(run);
    if (Option.isNone(saved)) {
        return yield* run.store === 'cache'
            ? new TestRunReplaced({
                  suite: run.suite,
                  variant: run.variant,
                  runId: run.id,
              })
            : new TestRunNotFound({runId: run.id, store: run.store});
    }
    if (saved.value.state !== 'Complete') {
        return yield* new TestRunIncomplete({
            suite: saved.value.suite,
            runId: saved.value.id,
            variant: saved.value.variant,
            state: saved.value.state,
        });
    }
    return saved.value;
});

export const compareRuns = <I, V extends TestResultSchemas['evaluations']>({
    from,
    to,
    suite,
    includeOnlyFrom = true,
}: {
    from: TestRun;
    to: TestRun;
    suite: TestResultSchemas<I, V>;
    includeOnlyFrom?: boolean | undefined;
}): Stream.Stream<
    TestResultComparison<TestResultOf<I, V>>,
    RepositoryError,
    TestRepository
> =>
    Stream.unwrap(
        Effect.gen(function* () {
            const repository = yield* TestRepository;
            const savedFrom = yield* requireComplete(repository, from);
            const savedTo = yield* requireComplete(repository, to);
            const equivalences = new Map(
                Object.entries(suite.evaluations).map(([name, {schemas}]) => [
                    name,
                    {
                        actual: Schema.toEquivalence(schemas.actual),
                        expected: Schema.toEquivalence(schemas.expected),
                    },
                ]),
            );
            const isChanged = (a: TestResult, b: TestResult) => {
                const equals = equivalences.get(b.evaluation);
                return (
                    equals === undefined ||
                    a.label !== b.label ||
                    a.measure !== b.measure ||
                    !equals.actual(a.actual, b.actual) ||
                    !equals.expected(a.expected, b.expected)
                );
            };
            const matchingTo = repository
                .getTestResultsStream(savedTo, suite)
                .pipe(
                    Stream.grouped(50),
                    Stream.mapEffect(
                        Effect.fnUntraced(function* (batch) {
                            const matches = yield* repository
                                .getTestResultsStream(savedFrom, suite, batch)
                                .pipe(Stream.runCollect);
                            const byKey = new Map(
                                matches.map(result => [
                                    resultKey(result),
                                    result,
                                ]),
                            );
                            return batch.map(
                                (
                                    to,
                                ): TestResultComparison<TestResultOf<I, V>> => {
                                    const from = byKey.get(resultKey(to));
                                    return from === undefined
                                        ? {_tag: 'OnlyTo', to}
                                        : {
                                              _tag: 'Matched',
                                              from,
                                              to,
                                              changed: isChanged(from, to),
                                          };
                                },
                            );
                        }),
                    ),
                    Stream.flattenIterable,
                );
            const onlyFrom = repository
                .getTestResultsStream(savedFrom, suite)
                .pipe(
                    Stream.grouped(50),
                    Stream.mapEffect(
                        Effect.fnUntraced(function* (batch) {
                            const matches = yield* repository
                                .getTestResultsStream(savedTo, suite, batch)
                                .pipe(Stream.runCollect);
                            const keys = new Set(matches.map(resultKey));
                            return batch
                                .filter(from => !keys.has(resultKey(from)))
                                .map(
                                    (
                                        from,
                                    ): TestResultComparison<
                                        TestResultOf<I, V>
                                    > => ({
                                        _tag: 'OnlyFrom',
                                        from,
                                    }),
                                );
                        }),
                    ),
                    Stream.flattenIterable,
                );
            return includeOnlyFrom
                ? matchingTo.pipe(Stream.concat(onlyFrom))
                : matchingTo;
        }),
    );

export const computeRunStats = Effect.fnUntraced(function* <
    I,
    V extends EvaluationsBound,
>({
    run,
    suite,
    predicate,
    groupBy,
}: {
    run: TestRun;
    suite: TestResultSchemas<I, V> & {readonly name: string};
    predicate?: (result: TestResultOf<I, V>) => boolean;
    groupBy?: GroupBy | undefined;
}) {
    const repository = yield* TestRepository;
    const saved = yield* requireComplete(repository, run);
    const stats = yield* makeRunStats<V, I>(suite, {groupBy});
    yield* repository.getTestResultsStream(saved, suite).pipe(
        Stream.runForEach(result =>
            Effect.sync(() => {
                if (predicate === undefined || predicate(result))
                    stats.add(result);
            }),
        ),
    );
    return stats.finish();
});
