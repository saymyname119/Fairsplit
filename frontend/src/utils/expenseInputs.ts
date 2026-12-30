import type { SplitItem, SplitStrategy } from '../api/client';

const SCALE = 10_000;

// Match the ledger's four decimal places. Reject extra precision instead of rounding the input.
export function inputUnits(value: number): number | null {
  const units = Math.round(value * SCALE);
  return value >= 0 && Number.isSafeInteger(units) && units / SCALE === value ? units : null;
}

const fields = { EXACT: 'amount', PERCENTAGE: 'percentage', SHARE: 'share' } as const;

// Build the submitted participants and the displayed total from the same inputs.
export function readSplit(
  strategy: SplitStrategy,
  ids: string[],
  values: Record<string, string>,
  amount: number,
) {
  const splits: SplitItem[] = [];
  let units = 0;
  for (const user_id of ids) {
    if (strategy === 'EQUAL') {
      splits.push({ user_id });
      continue;
    }
    const raw = values[user_id] ?? (strategy === 'SHARE' ? '1' : '');
    if (strategy === 'SHARE' && !raw.trim()) {
      return { splits: [], total: null, error: 'Enter each share, or use zero to exclude someone.' };
    }
    const value = Number(raw);
    const part = inputUnits(value);
    if (part === null) {
      return { splits: [], total: null, error: 'Use nonnegative split values with up to four decimal places.' };
    }
    units += part;
    if (part > 0) splits.push({ user_id, [fields[strategy]]: value });
  }
  let error = '';
  if (splits.length < 2) error = 'Choose at least two participants.';
  else if (strategy === 'EXACT' && units !== inputUnits(amount)) error = 'Exact amounts must add up to the expense total.';
  else if (strategy === 'PERCENTAGE' && units !== 100 * SCALE) error = 'Percentages must add up to 100%.';
  return { splits, total: units / SCALE, error };
}
