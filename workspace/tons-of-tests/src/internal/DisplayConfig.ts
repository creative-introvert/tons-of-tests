import colors from 'ansi-colors';

import type {DisplayConfig} from '../DisplayConfig.js';

export const makeDefault = (): DisplayConfig => ({
    colorize: true,
    columnPadding: 2,
    corner: '┼',
    cornerLeft: '├',
    cornerRight: '┤',
    cornerTop: '┬',
    cornerTopLeft: '┌',
    cornerTopRight: '┐',
    cornerBottomLeft: '└',
    cornerBottomRight: '┘',
    cornerBottom: '┴',
    horizontal: '─',
    vertical: '│',
});

/**
 * Colors a label by its valence. A new result has no match in the baseline.
 * Positive is green (new: blue), negative red (new: yellow), and neutral
 * uncolored (new: cyan).
 */
export const showLabel = (
    cfg: Pick<DisplayConfig, 'colorize'>,
    label: string,
    valence: number,
    isNew: boolean,
): string => {
    if (!cfg.colorize) return label;
    if (valence > 0) return isNew ? colors.blue(label) : colors.green(label);
    if (valence < 0) return isNew ? colors.yellow(label) : colors.red(label);
    return isNew ? colors.cyan(label) : label;
};
