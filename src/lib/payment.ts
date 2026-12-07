const MAX_PAYMENT_AMOUNT = 9_999_999_999.99;
const MONEY_EPSILON = 1e-7;

export function isValidCashReceived(received: number, due: number): boolean {
  return (
    Number.isFinite(received) &&
    Number.isFinite(due) &&
    received >= 0 &&
    due >= 0 &&
    received <= MAX_PAYMENT_AMOUNT &&
    due <= MAX_PAYMENT_AMOUNT &&
    Math.abs(received - Math.round(received * 100) / 100) < MONEY_EPSILON &&
    received + 0.000001 >= due
  );
}

export function calculateChange(received: number, due: number): number {
  if (!Number.isFinite(received) || !Number.isFinite(due)) return 0;
  return Math.max(Math.round((received - due) * 100) / 100, 0);
}
