/** Printing fractions as percentages, as the design tables and the timing checks show them. */

/**
 * Prints a fraction as a signed percentage to two decimals.
 *
 * @param fraction - The fraction, as 0.05 for 5 %.
 * @returns The percentage, `+` before zero or more and `-` before less.
 */
export function signedPercent(fraction: number): string {
  return `${signedNumber(fraction * 100, 2)} %`;
}

/**
 * Prints a number with an explicit sign.
 *
 * @param value - The number to print.
 * @param digits - The decimals to print.
 * @returns `value` with `digits` decimals, `+` before zero or more and `-` before less.
 */
export function signedNumber(value: number, digits: number): string {
  return `${value >= 0 ? "+" : ""}${value.toFixed(digits)}`;
}

/**
 * Prints a fraction as a percentage.
 *
 * @param fraction - The fraction, as 0.05 for 5 %.
 * @param digits - The decimals to print.
 * @returns The percentage, with a sign only when the fraction is negative.
 */
export function percentOf(fraction: number, digits: number): string {
  return `${(fraction * 100).toFixed(digits)} %`;
}
