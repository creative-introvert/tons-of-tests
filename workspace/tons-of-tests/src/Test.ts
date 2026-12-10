import {
    type Array,
    type Effect,
    type Option,
    type Schema,
    type Stream,
} from 'effect';

import type {Aggregate} from './Aggregate.js';
import * as internal from './internal/Test.js';
import type {Label} from './Label.js';
import type {Valence} from './Valence.js';

/** Codecs must encode deterministically and preserve values through JSON. */
export type TestSuiteSchemas<I, T> = {
    testCase: {
        input: Schema.Codec<I, unknown>;
        expected: Schema.Codec<T, unknown>;
    };
};

export type TestCases<I, T, E = never, R = never> =
    | ReadonlyArray<TestCase<I, T>>
    | Stream.Stream<TestCase<I, T>, E, R>;

/** What one evaluation returns for one case. Aggregates read this shape. */
export type EvaluationResult<A, B> = {
    readonly actual: A;
    readonly expected: B;
    /** Built-in or custom name following `Label.LabelSchema` rules. */
    readonly label: Label;
    /**
     * Any number for this result, such as an error, a distance, a latency, or a cost.
     * Must be finite. Does not go through the evaluation's schemas. `undefined` means no measure.
     */
    readonly measure?: number | undefined;
};

/**
 * Returns the result of one evaluation for one completed output.
 * Program errors stay in the Effect error channel. To evaluate an error, catch
 * it in your program and return an output value for this function to evaluate.
 */
export type Evaluate<O, T, A, B, E = never, R = never> = (
    output: O,
    expected: T,
) => Effect.Effect<EvaluationResult<A, B>, E, R>;

export type Evaluation<O, T, A, B, E = never, R = never> = {
    /** Store, compare, and show `actual` and `expected` with these. */
    readonly schemas: {
        readonly actual: Schema.Codec<A, unknown>;
        readonly expected: Schema.Codec<B, unknown>;
    };
    /** What a higher measure means. Defaults to `Valence.NEUTRAL`. */
    readonly valence?: Valence;
    /**
     * Unit of `measure`, such as `%` or `ms`. Reports show it after each measure.
     * Aggregates use it unless they set their own `unit`.
     */
    readonly unit?: string;
    /** What the evaluation measures. Reports list it in the LEGEND table under STATS. */
    readonly description?: string;
    readonly evaluate: Evaluate<O, T, A, B, E, R>;
    readonly aggregates: Array.NonEmptyReadonlyArray<Aggregate<A, B>>;
};

/** Any evaluations record. `E` and `R` bound the errors and services of every `evaluate`. */
export type Evaluations<O = any, T = any, E = any, R = any> = Readonly<
    Record<string, Evaluation<O, T, any, any, E, R>>
>;

/**
 * Bound for `V`. `never` accepts every `evaluate`. With `Evaluations<O, T>` here, an unannotated
 * `program` would leave `output` as `unknown`.
 */
export type EvaluationsBound = Evaluations<never, never>;

/** The `actual` type of one evaluation. */
export type ActualOf<V> = V extends {
    readonly schemas: {readonly actual: {readonly Type: infer A}};
}
    ? A
    : never;

/** The `expected` type of one evaluation. */
export type ExpectedOf<V> = V extends {
    readonly schemas: {readonly expected: {readonly Type: infer B}};
}
    ? B
    : never;

/** The effect that one evaluation's `evaluate` returns. */
export type EvaluateEffect<V> = V extends {
    readonly evaluate: (...args: never[]) => infer F;
}
    ? F
    : never;

/** Each evaluation checked against its own schemas, with its own errors and services. */
type EvaluationsOf<O, T, V> = {
    readonly [K in keyof V]: Evaluation<
        O,
        T,
        ActualOf<V[K]>,
        ExpectedOf<V[K]>,
        Effect.Error<EvaluateEffect<V[K]>>,
        Effect.Services<EvaluateEffect<V[K]>>
    >;
};

/**
 * Naked `V` is where TypeScript infers `V`. `EvaluationsOf` checks results and aggregates and types
 * `evaluate`'s parameters. `Evaluations<O, T>` lets an annotated `evaluate` fix `O` when there is no
 * program (`variants: {}`). Don't wrap any part in `NoInfer`: `O` would become `unknown`.
 */
export type CheckEvaluations<O, T, V> = V &
    EvaluationsOf<O, T, V> &
    Evaluations<O, T>;

/**
 * One `TestResult` type per evaluation, narrowed by `evaluation`. Numeric keys
 * become strings, as in `Object.keys`.
 */
export type TestResultOf<I, V> = {
    [K in keyof V & (string | number)]: TestResult<
        I,
        ActualOf<V[K]>,
        ExpectedOf<V[K]>,
        `${K}`
    >;
}[keyof V & (string | number)];

/** Errors from every `evaluate`. */
export type EvaluationsError<V> = {
    [K in keyof V]: Effect.Error<EvaluateEffect<V[K]>>;
}[keyof V];

/** Services used by any `evaluate`. */
export type EvaluationsServices<V> = {
    [K in keyof V]: Effect.Services<EvaluateEffect<V[K]>>;
}[keyof V];

export type TestSuitePrograms<I, O, E, R> =
    | {program: Program<I, O, E, R>; variants?: never}
    | {
          program?: never;
          variants: Readonly<Record<string, {program: Program<I, O, E, R>}>>;
      };

type SuiteProgram<S> = S extends {program: infer P}
    ? P
    : S extends {variants: infer V}
      ? V[keyof V] extends {program: infer P}
          ? P
          : never
      : never;

type ProgramEffect<S> =
    SuiteProgram<S> extends (...args: never[]) => infer F ? F : never;

/** Errors from every configured program and from the case stream. */
export type TestSuiteError<S> =
    | Effect.Error<ProgramEffect<S>>
    | Stream.Error<S extends {testCases: infer C} ? C : never>;

/** Callers provide all services used by any program or the case stream. */
export type TestSuiteServices<S> =
    | Effect.Services<ProgramEffect<S>>
    | Stream.Services<S extends {testCases: infer C} ? C : never>;

/**
 * Keep source effect types. Skip `evaluations` during inference so the suite supplies
 * the parameter types of each `evaluate`.
 */
export type InferTestSuite<S> = {
    [K in keyof S]: K extends 'evaluations' ? unknown : S[K];
};

export type SelectedProgram<S> = Program<
    SuiteProgram<S> extends (input: infer I) => unknown ? I : never,
    Effect.Success<ProgramEffect<S>>,
    Effect.Error<ProgramEffect<S>>,
    Effect.Services<ProgramEffect<S>>
>;

/**
 * Defines either one `program` or named `variants` that share cases, schemas,
 * and evaluations. A single program has the permanent variant ID `default`.
 * `Test.execute` needs an explicit selection for named variants, even when there is
 * only one. CLI reporting commands select all configured variants by default.
 * Variant IDs must be non-empty, contain no commas, and not start with `run:`.
 * Editing a program keeps its history; changing its ID starts another history.
 * An empty `variants` map keeps snapshots readable after all programs are removed.
 * CLI commands that execute tests require at least one configured variant.
 *
 * Runs the selected program once per distinct input/expected-value hash, then
 * runs each evaluation on its output. Later duplicates are warned about and
 * skipped; the first case's tags are kept. `O` and `T` describe the whole output
 * and expected value.
 *
 * `evaluations` is a non-empty record. Its names are yours, but must be
 * non-empty and contain no commas. Each evaluation
 * returns one result per case. Adding an evaluation keeps older runs readable;
 * removing or renaming one makes older runs that have it unreadable.
 */
export type TestSuite<
    I = unknown,
    O = unknown,
    T = unknown,
    E = never,
    R = never,
    V extends EvaluationsBound = Evaluations<O, T, never, never>,
> = {
    name: string;
    schemas: TestSuiteSchemas<I, T>;
    testCases: TestCases<I, T, E, R>;
    evaluations: V;
} & TestSuitePrograms<I, O, E, R>;

export type TestCase<I, T> = {
    input: I;
    expected: T;
    tags?: string[];
};

export type Program<I, O, E = never, R = never> = (
    input: I,
) => Effect.Effect<O, E, R>;

export type TestResult<
    I = unknown,
    A = unknown,
    B = unknown,
    N extends string = string,
> = {
    id: string;
    /** Hash of the original input and expected value, shared by all results of the case. */
    caseHash: string;
    /** Name of the evaluation that produced this result. */
    evaluation: N;
    /** Zero-based position of the case in the suite. */
    caseIndex: number;
    label: Label;
    measure?: number;
    input: I;
    actual: A;
    expected: B;
    tags: readonly string[];
};

export type TestResultComparison<R extends TestResult = TestResult> =
    | {
          _tag: 'Matched';
          from: R;
          to: R;
          changed: boolean;
      }
    | {_tag: 'OnlyFrom'; from: R}
    | {_tag: 'OnlyTo'; to: R};

/** The results that one STATS row covers. */
export type ResultGroup =
    | {readonly _tag: 'All'}
    /** Cases without tags. */
    | {readonly _tag: 'Untagged'}
    | {readonly _tag: 'Tag'; readonly tag: string}
    /** Sorted, without duplicates, at least one tag. */
    | {readonly _tag: 'TagSet'; readonly tags: ReadonlyArray<string>};

/**
 * `tag`: one group per tag; a case counts in each of its tags' groups.
 * `tag-set`: one group per exact set of tags; a case counts in one group.
 */
export type GroupBy = 'tag' | 'tag-set';

/** The stats of one evaluation over one group of results in one run. */
export type EvaluationStats = {
    readonly group: ResultGroup;
    readonly evaluation: string;
    readonly description?: string;
    /** Results of this evaluation that passed the filter, one per case. */
    readonly cases: number;
    /** In declared order. */
    readonly aggregates: ReadonlyArray<{
        readonly name: string;
        /** The aggregate's valence, else its evaluation's, else `NEUTRAL`. */
        readonly valence: Valence;
        readonly description?: string;
        /** Formats a value with the aggregate's unit. */
        readonly format: (value: number) => string;
        /** `None` when the aggregate had nothing to report. */
        readonly value: Option.Option<number>;
    }>;
};

/** Selects a program without running it or requiring its services. */
export const selectVariant = internal.selectVariant;

/**
 * Runs only the selected program, once per case. Then runs each `evaluate` once,
 * one after another, in declared order, and emits that case's results in the same
 * order. Named variants require an explicit selection; a single program uses
 * `default`. Its error and service types include every configured program, every
 * `evaluate`, and the case stream, even when the variant ID is a literal.
 * Dies before reading any case when the suite's evaluations are invalid.
 */
export const execute = internal.execute;
/**
 * Compares complete cached runs or snapshots without evaluating again.
 * The suite's codecs must decode both runs and require no Effect services.
 *
 * Results match by case hash and evaluation. A match changes when its label,
 * measure, actual value, or expected value changes. Rows follow `to` order, followed by
 * rows found only in `from`, in `from` order. Empty complete runs are valid
 * comparison endpoints. Resolve missing baselines before calling. Both runs must
 * still exist in their stores; a cached run replaced by another execution
 * cannot be read. Incompatible codecs fail with `TestValueError` or
 * `TestValueChanged`. Results of an
 * evaluation the suite no longer defines fail with `TestEvaluationNotFound`.
 *
 * With `includeOnlyFrom: false`, skips rows found only in `from` without reading
 * them. Results in `from` of a removed evaluation then cause no failure.
 */
export const compareRuns = internal.compareRuns;
/**
 * Computes each evaluation's aggregates over all matching results in a complete
 * cached run or snapshot, including unchanged results. Reads the run once and
 * keeps no results. Groups results like `makeRunStats`, after `predicate` picks
 * them. An evaluation without results gets `cases: 0`, and its aggregates
 * finish from their initial state.
 * The suite's codecs must still read that run. Resolve a missing baseline before
 * calling; it differs from an empty run.
 */
export const computeRunStats = internal.computeRunStats;
/**
 * Builds evaluation stats while a run streams past. Calls `start` once per
 * aggregate per evaluation per group, so evaluations and groups that share an
 * `Aggregate` value keep separate state. `add` accepts only results typed for
 * one of the suite's evaluations. Dies when the suite's evaluations are invalid.
 *
 * `finish` returns the `All` group first, then the other groups in the order
 * their first result arrived. Each group lists every evaluation of the suite,
 * in declared order. Without `groupBy`, `All` is the only group.
 * With `groupBy`, cases without tags form an `Untagged` group.
 *
 * Group count: `tag` makes at most (distinct tags + 2) groups. `tag-set` makes
 * at most (distinct tag sets + 2) groups, and never more than cases + 1.
 * Aggregates that keep every measure, such as `Measure.median`, store each
 * measure once per group it falls into: (1 + the case's tag count) times with
 * `tag`, and 2 times with `tag-set`.
 */
export const makeRunStats = internal.makeRunStats;
