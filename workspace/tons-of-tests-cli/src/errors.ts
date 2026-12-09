import * as PT from '@creative-introvert/tons-of-tests';
import {Console, Effect, Schema} from 'effect';

import type {AppConfigShape} from './Config.js';
import {InvalidCommandOptions} from './common.js';

/**
 * Failures the CLI explains with next steps. Other failures, such as database
 * errors, errors from suite programs, and defects, keep Effect's default report
 * with their original cause.
 */
const KnownFailure = Schema.Union([
    InvalidCommandOptions,
    PT.Error.TestVariantRequired,
    PT.Error.TestVariantNotFound,
    PT.Error.TestRunNotCached,
    PT.Error.TestRunIncomplete,
    PT.Error.TestRunNotFound,
    PT.Error.TestRunReplaced,
    PT.Error.TestRunMismatch,
    PT.Error.TestBaselineNotFound,
    PT.Error.TestRunDuplicate,
    PT.Error.TestEvaluationNotFound,
    PT.Error.TestValueError,
    PT.Error.TestValueChanged,
    PT.Error.RepositoryFormatError,
    PT.Error.RepositoryPathConflict,
]);
type KnownFailure = typeof KnownFailure.Type;

export const isKnownFailure = Schema.is(KnownFailure);

type Diagnostic = {
    readonly details: ReadonlyArray<readonly [label: string, value: string]>;
    readonly nextSteps: ReadonlyArray<string>;
};

const listRuns = 'Run the `runs` command to list snapshot IDs.';

const diagnose = (
    error: KnownFailure,
    config: Pick<AppConfigShape, 'snapshotPath'>,
): Diagnostic => {
    switch (error._tag) {
        case 'InvalidCommandOptions':
            return {details: [], nextSteps: []};
        case 'TestVariantRequired':
        case 'TestVariantNotFound':
            return {
                details: [],
                nextSteps: [
                    error.variants.length === 0
                        ? 'Add a variant to the suite.'
                        : 'Pass --variant with one of the listed variants.',
                ],
            };
        case 'TestRunNotCached':
            return {
                details: [],
                nextSteps: [
                    `Run \`summarize --variant ${error.variant}\` to run the tests, then commit again.`,
                ],
            };
        case 'TestRunIncomplete':
            return {
                details: [],
                nextSteps: [
                    error.state === 'Failed'
                        ? 'Run the tests again. If they fail, fix the reported error first.'
                        : 'Wait for the other command to finish, or run the tests again.',
                ],
            };
        case 'TestRunNotFound':
            return error.store === 'snapshot'
                ? {
                      details: [['Snapshot file', config.snapshotPath]],
                      nextSteps: [listRuns],
                  }
                : {details: [], nextSteps: ['Run the tests again.']};
        case 'TestRunReplaced':
            return {
                details: [],
                nextSteps: [
                    'Run one command per variant at a time, then try again.',
                ],
            };
        case 'TestRunMismatch':
            return {details: [], nextSteps: [listRuns]};
        case 'TestBaselineNotFound':
            return {
                details: [['Snapshot file', config.snapshotPath]],
                nextSteps: [
                    `Run \`commit --variant ${error.variant}\` to save a baseline.`,
                    listRuns,
                ],
            };
        case 'TestRunDuplicate':
            return {details: [], nextSteps: ['Select each variant only once.']};
        case 'TestEvaluationNotFound':
            return {
                details: [],
                nextSteps: [
                    error.store === 'cache'
                        ? 'Run again without --cached.'
                        : `Add evaluation ${JSON.stringify(error.evaluation)} back to the suite to read this run.`,
                ],
            };
        case 'TestValueError':
            return {
                details: [],
                nextSteps:
                    error.operation === 'encode'
                        ? [
                              'Fix the value, or change its schema so that it accepts the value.',
                          ]
                        : error.operation === 'decode'
                          ? [
                                'The schema may have changed since this run was saved. Run the tests again without --cached.',
                                'To read older snapshots, restore the schema they were saved with.',
                            ]
                          : [
                                'Change the schema so that it can decode the JSON it encodes.',
                            ],
            };
        case 'TestValueChanged':
            return {
                details: [],
                nextSteps: [
                    'Change the schema so that saving and reading back gives the same value. For example, avoid unions where several members accept the same JSON.',
                ],
            };
        case 'RepositoryFormatError':
            return {
                details: [
                    ['Found format', String(error.foundVersion)],
                    ['Expected format', String(error.expectedVersion)],
                ],
                nextSteps: [
                    error.store === 'snapshot'
                        ? 'Move the file aside, or set snapshotPath to a new file. tons-of-tests does not upgrade old files.'
                        : 'Delete the cache file and try again.',
                ],
            };
        case 'RepositoryPathConflict':
            return {
                details: [],
                nextSteps: [
                    'Set cachePath to a different file, or remove it to use the default.',
                ],
            };
    }
};

const indent = (text: string, prefix: string) =>
    text.replaceAll('\n', `\n${prefix}`);

const renderFailure = (
    error: KnownFailure,
    config: Pick<AppConfigShape, 'snapshotPath'>,
): string => {
    const {details, nextSteps} = diagnose(error, config);
    return [
        `Error: ${indent(error.message, '  ')}`,
        details.length === 0
            ? ''
            : [
                  'Details:',
                  ...details.map(([label, value]) => `  ${label}: ${value}`),
              ].join('\n'),
        nextSteps.length === 0
            ? ''
            : [
                  'Next steps:',
                  ...nextSteps.map(
                      (step, index) =>
                          `  ${index + 1}. ${indent(step, '     ')}`,
                  ),
              ].join('\n'),
    ]
        .filter(section => section.length > 0)
        .join('\n\n');
};

/** Prints the failure for a person and sets exit code 1. */
export const reportFailure = (
    error: KnownFailure,
    config: Pick<AppConfigShape, 'snapshotPath'>,
): Effect.Effect<void> =>
    Console.error(renderFailure(error, config)).pipe(
        Effect.andThen(
            Effect.sync(() => {
                process.exitCode = 1;
            }),
        ),
    );
