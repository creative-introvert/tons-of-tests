import * as t from '@effect/vitest';
import {Context, Effect, Option, Schema, Stream} from 'effect';

import * as Aggregate from '../Aggregate.js';
import * as Classify from '../Classify.js';
import * as Measure from '../Measure.js';
import * as Test from '../Test.js';
import type {
    TestVariantNotFound,
    TestVariantRequired,
} from '../RepositoryError.js';
import type {TestValueChanged, TestValueError} from '../TestValueError.js';

class First extends Context.Service<First, {value: number}>()('First') {}
class Second extends Context.Service<Second, {value: number}>()('Second') {}
class Cases extends Context.Service<Cases, {value: number}>()('Cases') {}
class Judge extends Context.Service<Judge, {value: number}>()('Judge') {}

const schemas = {
    testCase: {
        input: Schema.Finite,
        expected: Schema.Struct({value: Schema.Finite}),
    },
};

type LibraryError =
    | TestValueError
    | TestValueChanged
    | TestVariantRequired
    | TestVariantNotFound;
type FirstError = {readonly _tag: 'FirstError'};
type SecondError = {readonly _tag: 'SecondError'};
type CasesError = {readonly _tag: 'CasesError'};
type JudgeError = {readonly _tag: 'JudgeError'};

const cases = Stream.fromEffect(
    Effect.gen(function* () {
        const {value} = yield* Cases;
        if (value < 0) return yield* Effect.fail({_tag: 'CasesError'} as const);
        return {input: value, expected: {value}};
    }),
);

const first = (input: number) =>
    Effect.gen(function* () {
        const {value} = yield* First;
        if (value < 0) return yield* Effect.fail({_tag: 'FirstError'} as const);
        return {value: input + value};
    });

const second = (input: number) =>
    Effect.gen(function* () {
        const {value} = yield* Second;
        if (value < 0)
            return yield* Effect.fail({_tag: 'SecondError'} as const);
        return {value: input + value};
    });

const results = Test.execute(
    {
        name: 'inferred',
        schemas,
        testCases: cases,
        variants: {A: {program: first}, B: {program: second}},
        evaluations: {
            judged: {
                schemas: {actual: Schema.String, expected: Schema.Finite},
                evaluate: (output, expected) => {
                    t.expectTypeOf(output).toEqualTypeOf<{value: number}>();
                    t.expectTypeOf(expected).toEqualTypeOf<{
                        readonly value: number;
                    }>();
                    return Effect.gen(function* () {
                        const judge = yield* Judge;
                        if (judge.value < 0)
                            return yield* Effect.fail({
                                _tag: 'JudgeError',
                            } as const);
                        return {
                            actual: String(output.value),
                            expected: expected.value,
                            label: 'TP',
                            measure: judge.value,
                        };
                    });
                },
                aggregates: [Measure.mean()],
            },
            exact: {
                schemas: {actual: Schema.Finite, expected: Schema.Finite},
                evaluate: (output, expected) =>
                    Effect.succeed({
                        actual: output.value,
                        expected: expected.value,
                        label: 'TP',
                    }),
                aggregates: [Classify.precision(), Classify.recall()],
            },
        },
    },
    {variant: 'A'},
);

t.it(
    'joins the channels of every program, the case stream, and every evaluate',
    () => {
        t.expectTypeOf<Stream.Success<typeof results>>().toEqualTypeOf<
            | Test.TestResult<number, string, number, 'judged'>
            | Test.TestResult<number, number, number, 'exact'>
        >();
        t.expectTypeOf<Stream.Error<typeof results>>().toEqualTypeOf<
            LibraryError | FirstError | SecondError | CasesError | JudgeError
        >();
        t.expectTypeOf<Stream.Services<typeof results>>().toEqualTypeOf<
            First | Second | Cases | Judge
        >();
    },
);

t.it('narrows actual and expected by evaluation', () => {
    const narrow = (testResult: Stream.Success<typeof results>) => {
        if (testResult.evaluation === 'judged') {
            t.expectTypeOf(testResult.actual).toEqualTypeOf<string>();
        } else {
            t.expectTypeOf(testResult.actual).toEqualTypeOf<number>();
        }
        t.expectTypeOf(testResult.expected).toEqualTypeOf<number>();
    };
    t.expectTypeOf(narrow).toBeFunction();
});

const text = {
    schemas: {actual: Schema.String, expected: Schema.String},
    evaluate: (output: string, expected: string) =>
        Effect.succeed({actual: output, expected, label: 'TP'}),
    aggregates: [Measure.median()] as const,
};

t.it('turns numeric evaluation keys into string evaluation names', () => {
    t.expectTypeOf<
        Test.TestResultOf<number, {42: typeof text}>['evaluation']
    >().toEqualTypeOf<'42'>();
    t.expectTypeOf<
        Test.TestResultOf<number, {42: typeof text; named: typeof text}>
    >().toEqualTypeOf<
        | Test.TestResult<number, string, string, '42'>
        | Test.TestResult<number, string, string, 'named'>
    >();
});

t.it('accepts only results typed for one of the evaluations', () => {
    const base = {
        id: 'id',
        caseHash: 'case',
        caseIndex: 0,
        input: 1,
        label: 'TP',
        tags: [],
    };
    void Effect.gen(function* () {
        const {add} = yield* Test.makeRunStats({
            name: 'typed-aggregation',
            evaluations: {text, 42: text},
        });
        add({...base, evaluation: 'text', actual: 'a', expected: 'b'});
        add({...base, evaluation: '42', actual: 'a', expected: 'b'});
        // @ts-expect-error The suite has no evaluation with this name.
        add({...base, evaluation: 'unknown', actual: 'a', expected: 'b'});
        // @ts-expect-error `text` actual values are strings.
        add({...base, evaluation: 'text', actual: 1, expected: 'b'});
    });
});

t.it('infers single programs and empty variant maps', () => {
    const single = Test.execute({
        name: 'single',
        schemas,
        testCases: cases,
        program: first,
        evaluations: {
            exact: {
                schemas: {actual: Schema.Finite, expected: Schema.Finite},
                evaluate: (output, expected) =>
                    Effect.succeed({
                        actual: output.value,
                        expected: expected.value,
                        label: 'TP',
                    }),
                aggregates: [Measure.median()],
            },
        },
    });
    t.expectTypeOf<Stream.Error<typeof single>>().toEqualTypeOf<
        LibraryError | FirstError | CasesError
    >();
    t.expectTypeOf<Stream.Services<typeof single>>().toEqualTypeOf<
        First | Cases
    >();
    const empty = Test.execute({
        name: 'empty',
        schemas,
        testCases: cases,
        variants: {},
        evaluations: {
            exact: {
                schemas: {actual: Schema.Finite, expected: Schema.Finite},
                evaluate: (output: {value: number}, expected) =>
                    Effect.succeed({
                        actual: output.value,
                        expected: expected.value,
                        label: 'TP',
                    }),
                aggregates: [Measure.median()],
            },
        },
    });
    t.expectTypeOf<Stream.Error<typeof empty>>().toEqualTypeOf<
        LibraryError | CasesError
    >();
    t.expectTypeOf<Stream.Services<typeof empty>>().toEqualTypeOf<Cases>();
});

t.it('selects without requiring any program services', () => {
    const selected = Test.selectVariant(
        {
            name: 'selected',
            variants: {
                A: {program: (input: number) => Effect.as(First, input)},
                B: {program: (input: number) => Effect.as(Second, input)},
            },
        },
        'A',
    );
    t.expectTypeOf<Effect.Services<typeof selected>>().toEqualTypeOf<never>();
    t.expectTypeOf<
        Effect.Services<ReturnType<Effect.Success<typeof selected>['program']>>
    >().toEqualTypeOf<First | Second>();
});

t.it('rejects invalid evaluations', () => {
    const common = {
        name: 'invalid',
        schemas,
        testCases: [{input: 1, expected: {value: 1}}],
        program: (input: number) => Effect.succeed(input),
    };
    void Test.execute({
        ...common,
        evaluations: {
            exact: {
                schemas: {actual: Schema.Finite, expected: Schema.Finite},
                // @ts-expect-error evaluate must return values its schemas describe.
                evaluate: (output, expected) =>
                    Effect.succeed({
                        actual: String(output),
                        expected: expected.value,
                        label: 'TP',
                    }),
                aggregates: [Measure.median()],
            },
        },
    });
    void Test.execute({
        ...common,
        evaluations: {
            exact: {
                schemas: {actual: Schema.Finite, expected: Schema.Finite},
                evaluate: (output, expected) =>
                    Effect.succeed({
                        actual: output,
                        expected: expected.value,
                        label: 'TP',
                    }),
                aggregates: [
                    // @ts-expect-error Aggregates must accept the evaluation's actual and expected types.
                    Aggregate.make<number, string, string>({
                        name: 'length',
                        initial: () => 0,
                        step: (n, {actual}) => n + actual.length,
                        finish: n => Option.some(n),
                    }),
                ],
            },
        },
    });
    void Test.execute({
        ...common,
        evaluations: {
            exact: {
                schemas: {actual: Schema.Finite, expected: Schema.Finite},
                evaluate: (output, expected) =>
                    Effect.succeed({
                        actual: output,
                        expected: expected.value,
                        label: 'TP',
                    }),
                // @ts-expect-error An evaluation needs at least one aggregate.
                aggregates: [],
            },
        },
    });
});

t.it('rejects incompatible programs and invalid program forms', () => {
    const evaluations = {
        exact: {
            schemas: {actual: Schema.Finite, expected: Schema.Finite},
            evaluate: (output: number, expected: {readonly value: number}) =>
                Effect.succeed({
                    actual: output,
                    expected: expected.value,
                    label: 'TP',
                }),
            aggregates: [Measure.median()] as const,
        },
    };
    const common = {
        name: 'invalid',
        schemas,
        testCases: [{input: 1, expected: {value: 1}}],
        evaluations,
    };
    // @ts-expect-error A suite must define exactly one program form.
    void Test.execute({...common, program: Effect.succeed, variants: {}});
    // @ts-expect-error A suite must define one program form.
    void Test.execute(common);
    void Test.execute({
        ...common,
        // @ts-expect-error evaluate must accept every program's output.
        variants: {A: {program: (_: number) => Effect.succeed('wrong')}},
    });
    void Test.execute({
        ...common,
        // @ts-expect-error Each case's expected value must fit the expected codec.
        testCases: [{input: 1, expected: 'wrong'}],
        program: (input: number) => Effect.succeed(input),
    });
});
