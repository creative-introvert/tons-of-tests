import colors from 'ansi-colors';
import {sum} from 'effect/Number';

import type {DisplayConfig} from '../DisplayConfig.js';

export const showBorder = (
    cfg: DisplayConfig,
    columnWidths: number[],
    position: 'top' | 'top-title' | 'middle' | 'bottom-title' | 'bottom',
): string => {
    const l = {
        'top-title': cfg.cornerTopLeft,
        top: cfg.cornerTopLeft,
        middle: cfg.cornerLeft,
        'bottom-title': cfg.cornerLeft,
        bottom: cfg.cornerBottomLeft,
    };

    const r = {
        'top-title': cfg.cornerTopRight,
        top: cfg.cornerTopRight,
        middle: cfg.cornerRight,
        'bottom-title': cfg.cornerRight,
        bottom: cfg.cornerBottomRight,
    };

    const m = {
        'top-title': cfg.horizontal,
        top: cfg.cornerTop,
        middle: cfg.corner,
        'bottom-title': cfg.cornerTop,
        bottom: cfg.cornerBottom,
    };

    const border = `${colors.gray(
        l[position] +
            columnWidths.reduce(
                (s, w, i, xs) =>
                    s +
                    (i < xs.length - 1
                        ? cfg.horizontal.repeat(w + cfg.columnPadding) +
                          m[position]
                        : cfg.horizontal.repeat(w + cfg.columnPadding)),
                '',
            ) +
            r[position],
    )}\n`;
    return cfg.colorize ? border : colors.unstyle(border);
};

export const showHeader = (
    cfg: DisplayConfig,
    columnWidths: number[],
    columns: {label: string}[],
): string => {
    const header = `${
        columns
            .map(
                ({label}, i) =>
                    `${colors.gray(cfg.vertical)} ${colors.dim(label.padEnd(columnWidths[i]))} `,
            )
            .join('') + colors.gray(cfg.vertical)
    }\n`;
    return cfg.colorize ? header : colors.unstyle(header);
};

export const showTitle = (
    cfg: DisplayConfig,
    columnWidths: number[],
    title: string,
): string => {
    const diff = title.length - colors.stripColor(title).length;
    const heading = `${
        showBorder(cfg, columnWidths, 'top-title') +
        colors.gray(cfg.vertical) +
        title
            .padStart(title.length + 1)
            .padEnd(
                diff + columnWidths.reduce(sum) + columnWidths.length * 3 - 1,
            ) +
        colors.gray(cfg.vertical)
    }\n${showBorder(cfg, columnWidths, 'bottom-title')}`;
    return cfg.colorize ? heading : colors.unstyle(heading);
};

export const showRow = (
    cfg: DisplayConfig,
    row: ReadonlyArray<readonly [string, ReadonlyArray<string>]>,
    columnWidths: number[],
    height: number,
) => {
    let s = '';
    for (let j = 0; j < height; j++) {
        for (let columnIndex = 0; columnIndex < row.length; columnIndex++) {
            const [_key, values] = row[columnIndex];
            const x = values[j];
            const u = colors.stripColor(x);
            const w = columnWidths[columnIndex];
            const n = w + x.length - u.length;
            s += `${colors.gray(cfg.vertical)} ${x.padEnd(n)} `;
        }
        s += `${colors.gray(cfg.vertical)}\n`;
    }
    return cfg.colorize ? s : colors.unstyle(s);
};

/** Whole numbers as they are, other numbers with two decimals. */
export const formatNumber = (n: number): string =>
    Number.isInteger(n) ? String(n) : n.toFixed(2);

/** Appends a space and `unit` when there is a unit. */
export const withUnit = (text: string, unit: string | undefined): string =>
    unit === undefined ? text : `${text} ${unit}`;

/** Green when a change is better, red when it is worse, else uncolored. */
export const colorChange = (
    cfg: Pick<DisplayConfig, 'colorize'>,
    delta: number,
    valence: number,
    text: string,
): string => {
    const direction = Math.sign(delta) * valence;
    if (!cfg.colorize || direction === 0) return text;
    return direction > 0 ? colors.green(text) : colors.red(text);
};
