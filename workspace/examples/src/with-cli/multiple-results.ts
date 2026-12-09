import {Classify, type Test} from '@creative-introvert/tons-of-tests';
import * as CLI from '@creative-introvert/tons-of-tests-cli';
import {Effect, Schema} from 'effect';

const Field = Schema.NullOr(Schema.String);
const Bant = Schema.Struct({
    budget: Field,
    authority: Field,
    need: Field,
    timeline: Field,
});
type Bant = typeof Bant.Type;

const classify = Classify.makeClassify({isEqual: Schema.toEquivalence(Field)});

// One evaluation per field. Each gets its own result row and aggregates.
const evaluateField = (
    field: keyof Bant,
): Test.Evaluation<Bant, Bant, string | null, string | null> => ({
    schemas: {actual: Field, expected: Field},
    evaluate: (output, expected) =>
        Effect.succeed({
            actual: output[field],
            expected: expected[field],
            label: classify(output[field], expected[field]),
        }),
    aggregates: [Classify.precision(), Classify.recall()],
});

// A fixed response keeps this example runnable without an LLM service.
const inferBant = (_transcript: string): Effect.Effect<Bant> =>
    Effect.succeed({
        budget: '5000 EUR',
        authority: 'CFO',
        need: 'CRM',
        timeline: null,
    });

CLI.run({
    testSuite: {
        name: 'with-cli-multiple-results',
        testCases: [
            {
                input: 'The CFO approved 50000 EUR for a CRM. We need it by December.',
                expected: {
                    budget: '50000 EUR',
                    authority: 'CFO',
                    need: 'CRM',
                    timeline: 'December',
                },
                tags: ['enterprise'],
            },
        ],
        program: inferBant,
        schemas: {
            testCase: {input: Schema.String, expected: Bant},
        },
        evaluations: {
            budget: evaluateField('budget'),
            authority: evaluateField('authority'),
            need: evaluateField('need'),
            timeline: evaluateField('timeline'),
        },
    },
    snapshotPath: 'with-cli-multiple-results.db',
});
