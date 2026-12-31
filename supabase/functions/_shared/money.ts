
/**
 * REWARIO
 * Shared Edge Function Money Utilities
 *
 * Financial rules:
 * - Store monetary amounts as integer minor units.
 * - Never use floating-point arithmetic for money.
 * - Require an explicit currency.
 * - Apply currency-specific decimal precision.
 * - Never perform implicit currency conversion.
 * - Keep monetary balances separate from reward points.
 *
 * IMPORTANT:
 * These utilities perform calculations and validation.
 * They do not replace database transactions, ledger
 * integrity controls, payment verification or settlement.
 */

export type SupportedCurrency =
  | "NGN"
  | "GHS"
  | "USD"
  | "GBP"
  | "EUR"
  | "JPY"
  | "KWD";

export interface Money {
  readonly amountMinor: bigint;
  readonly currency: SupportedCurrency;
}

export interface MoneyInput {
  amount: string;
  currency: SupportedCurrency;
}

export interface CurrencyDefinition {
  code: SupportedCurrency;
  name: string;
  minorUnit: number;
}

export class MoneyError extends Error {
  readonly code: string;

  constructor(
    message: string,
    code = "INVALID_MONEY",
  ) {
    super(message);
    this.name = "MoneyError";
    this.code = code;
  }
}

/**
 * Currency precision registry.
 *
 * Extend this registry deliberately when Rewario
 * activates additional supported countries/currencies.
 *
 * This is an application allowlist, not a complete
 * ISO 4217 currency database.
 */
export const CURRENCIES: Record<
  SupportedCurrency,
  CurrencyDefinition
> = {
  NGN: {
    code: "NGN",
    name: "Nigerian naira",
    minorUnit: 2,
  },

  GHS: {
    code: "GHS",
    name: "Ghanaian cedi",
    minorUnit: 2,
  },

  USD: {
    code: "USD",
    name: "US dollar",
    minorUnit: 2,
  },

  GBP: {
    code: "GBP",
    name: "British pound",
    minorUnit: 2,
  },

  EUR: {
    code: "EUR",
    name: "Euro",
    minorUnit: 2,
  },

  JPY: {
    code: "JPY",
    name: "Japanese yen",
    minorUnit: 0,
  },

  KWD: {
    code: "KWD",
    name: "Kuwaiti dinar",
    minorUnit: 3,
  },
};

const MAX_DECIMAL_LENGTH = 30;

function assertCurrency(
  currency: string,
): asserts currency is SupportedCurrency {
  if (
    !Object.prototype.hasOwnProperty.call(
      CURRENCIES,
      currency,
    )
  ) {
    throw new MoneyError(
      `Unsupported currency: ${currency}`,
      "UNSUPPORTED_CURRENCY",
    );
  }
}

export function getCurrencyDefinition(
  currency: SupportedCurrency,
): CurrencyDefinition {
  assertCurrency(currency);

  return CURRENCIES[currency];
}

export function getCurrencyMinorUnit(
  currency: SupportedCurrency,
): number {
  return getCurrencyDefinition(currency).minorUnit;
}

function getMinorUnitFactor(
  currency: SupportedCurrency,
): bigint {
  const precision = getCurrencyMinorUnit(currency);

  return 10n ** BigInt(precision);
}

/**
 * Parse a decimal monetary string into integer minor units.
 *
 * Examples:
 * NGN "1250.50" -> 125050
 * JPY "1250"    -> 1250
 * KWD "12.345"  -> 12345
 *
 * Numbers are deliberately not accepted as input.
 */
export function parseMoney(
  amount: string,
  currency: SupportedCurrency,
): Money {
  assertCurrency(currency);

  if (
    typeof amount !== "string" ||
    amount.length === 0 ||
    amount.length > MAX_DECIMAL_LENGTH
  ) {
    throw new MoneyError(
      "Money amount must be a valid decimal string.",
    );
  }

  const precision = getCurrencyMinorUnit(currency);

  const pattern =
    precision === 0
      ? /^-?(0|[1-9]\d*)$/
      : new RegExp(
          `^-?(0|[1-9]\\d*)(?:\\.(\\d{1,${precision}}))?$`,
        );

  if (!pattern.test(amount)) {
    throw new MoneyError(
      `Invalid ${currency} amount or decimal precision.`,
      "INVALID_MONEY_PRECISION",
    );
  }

  const negative = amount.startsWith("-");
  const unsigned = negative ? amount.slice(1) : amount;

  const [wholePart, fractionPart = ""] =
    unsigned.split(".");

  const factor = getMinorUnitFactor(currency);

  const paddedFraction = fractionPart.padEnd(
    precision,
    "0",
  );

  const wholeMinor = BigInt(wholePart) * factor;

  const fractionMinor =
    precision === 0
      ? 0n
      : BigInt(paddedFraction || "0");

  const absoluteMinor = wholeMinor + fractionMinor;

  const amountMinor = negative
    ? -absoluteMinor
    : absoluteMinor;

  return Object.freeze({
    amountMinor,
    currency,
  });
}

/**
 * Create Money from integer minor units.
 *
 * Use this when reading validated integer amounts
 * from the financial database.
 */
export function moneyFromMinorUnits(
  amountMinor: bigint,
  currency: SupportedCurrency,
): Money {
  assertCurrency(currency);

  if (typeof amountMinor !== "bigint") {
    throw new MoneyError(
      "Minor-unit amount must be a bigint.",
    );
  }

  return Object.freeze({
    amountMinor,
    currency,
  });
}

/**
 * Create a zero-value Money object.
 */
export function zeroMoney(
  currency: SupportedCurrency,
): Money {
  return moneyFromMinorUnits(0n, currency);
}

/**
 * Convert a Money object to its exact decimal string.
 *
 * No floating-point conversion occurs.
 */
export function moneyToDecimal(
  money: Money,
): string {
  assertCurrency(money.currency);

  if (typeof money.amountMinor !== "bigint") {
    throw new MoneyError(
      "Invalid Money object.",
    );
  }

  const precision = getCurrencyMinorUnit(
    money.currency,
  );

  const factor = getMinorUnitFactor(
    money.currency,
  );

  const negative = money.amountMinor < 0n;

  const absolute = negative
    ? -money.amountMinor
    : money.amountMinor;

  const whole = absolute / factor;

  if (precision === 0) {
    return `${negative ? "-" : ""}${whole}`;
  }

  const fraction = (absolute % factor)
    .toString()
    .padStart(precision, "0");

  return `${negative ? "-" : ""}${whole}.${fraction}`;
}

/**
 * Ensure two Money objects use the same currency.
 */
function assertSameCurrency(
  first: Money,
  second: Money,
): void {
  assertCurrency(first.currency);
  assertCurrency(second.currency);

  if (first.currency !== second.currency) {
    throw new MoneyError(
      "Currency mismatch. Explicit conversion is required.",
      "CURRENCY_MISMATCH",
    );
  }
}

/**
 * Add two monetary amounts.
 */
export function addMoney(
  first: Money,
  second: Money,
): Money {
  assertSameCurrency(first, second);

  return moneyFromMinorUnits(
    first.amountMinor + second.amountMinor,
    first.currency,
  );
}

/**
 * Subtract one monetary amount from another.
 */
export function subtractMoney(
  first: Money,
  second: Money,
): Money {
  assertSameCurrency(first, second);

  return moneyFromMinorUnits(
    first.amountMinor - second.amountMinor,
    first.currency,
  );
}

/**
 * Compare two monetary amounts.
 *
 * Returns:
 * -1 when first is smaller.
 *  0 when equal.
 *  1 when first is larger.
 */
export function compareMoney(
  first: Money,
  second: Money,
): -1 | 0 | 1 {
  assertSameCurrency(first, second);

  if (first.amountMinor < second.amountMinor) {
    return -1;
  }

  if (first.amountMinor > second.amountMinor) {
    return 1;
  }

  return 0;
}

export function isEqualMoney(
  first: Money,
  second: Money,
): boolean {
  return compareMoney(first, second) === 0;
}

export function isPositiveMoney(
  money: Money,
): boolean {
  return money.amountMinor > 0n;
}

export function isNegativeMoney(
  money: Money,
): boolean {
  return money.amountMinor < 0n;
}

export function isZeroMoney(
  money: Money,
): boolean {
  return money.amountMinor === 0n;
}

/**
 * Calculate a percentage of an amount.
 *
 * The percentage is expressed in basis points:
 * 10000 = 100%
 *  1000 = 10%
 *   100 = 1%
 *
 * Rounding is explicitly half-up.
 */
export function calculatePercentage(
  money: Money,
  basisPoints: number,
): Money {
  if (
    !Number.isSafeInteger(basisPoints) ||
    basisPoints < 0
  ) {
    throw new MoneyError(
      "Percentage basis points must be a non-negative integer.",
    );
  }

  const numerator =
    money.amountMinor * BigInt(basisPoints);

  const denominator = 10000n;

  const negative = numerator < 0n;

  const absolute = negative
    ? -numerator
    : numerator;

  let quotient = absolute / denominator;
  const remainder = absolute % denominator;

  if (remainder * 2n >= denominator) {
    quotient += 1n;
  }

  return moneyFromMinorUnits(
    negative ? -quotient : quotient,
    money.currency,
  );
}

/**
 * Multiply money by a whole-number quantity.
 */
export function multiplyMoney(
  money: Money,
  quantity: number,
): Money {
  if (!Number.isSafeInteger(quantity)) {
    throw new MoneyError(
      "Quantity must be a safe whole number.",
    );
  }

  return moneyFromMinorUnits(
    money.amountMinor * BigInt(quantity),
    money.currency,
  );
}

/**
 * Divide money into equal integer minor-unit portions.
 *
 * Any remainder is returned separately so that
 * it is never silently discarded.
 */
export function divideMoney(
  money: Money,
  divisor: number,
): {
  quotient: Money;
  remainderMinor: bigint;
} {
  if (
    !Number.isSafeInteger(divisor) ||
    divisor <= 0
  ) {
    throw new MoneyError(
      "Divisor must be a positive whole number.",
    );
  }

  const divisorBigInt = BigInt(divisor);

  return {
    quotient: moneyFromMinorUnits(
      money.amountMinor / divisorBigInt,
      money.currency,
    ),

    remainderMinor:
      money.amountMinor % divisorBigInt,
  };
}

/**
 * Calculate the sum of monetary amounts.
 */
export function sumMoney(
  amounts: Money[],
  currency: SupportedCurrency,
): Money {
  assertCurrency(currency);

  let total = 0n;

  for (const amount of amounts) {
    if (amount.currency !== currency) {
      throw new MoneyError(
        "All amounts must use the same currency.",
        "CURRENCY_MISMATCH",
      );
    }

    total += amount.amountMinor;
  }

  return moneyFromMinorUnits(total, currency);
}

/**
 * Calculate the absolute value of a monetary amount.
 */
export function absoluteMoney(
  money: Money,
): Money {
  return moneyFromMinorUnits(
    money.amountMinor < 0n
      ? -money.amountMinor
      : money.amountMinor,
    money.currency,
  );
}

/**
 * Format money for display.
 *
 * BigInt is used for the whole-unit portion.
 * The fractional portion is inserted as an exact
 * decimal string, avoiding floating-point arithmetic.
 *
 * This is for presentation only. Never store the
 * formatted result as the financial database amount.
 */
export function formatMoney(
  money: Money,
  locale = "en-NG",
): string {
  assertCurrency(money.currency);

  const precision = getCurrencyMinorUnit(
    money.currency,
  );

  const factor = getMinorUnitFactor(
    money.currency,
  );

  const negative = money.amountMinor < 0n;

  const absolute = negative
    ? -money.amountMinor
    : money.amountMinor;

  const whole = absolute / factor;

  const fraction = precision === 0
    ? ""
    : (absolute % factor)
        .toString()
        .padStart(precision, "0");

  const formatter = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: money.currency,
    minimumFractionDigits: precision,
    maximumFractionDigits: precision,
  });

  const parts = formatter.formatToParts(whole);

  let decimalInserted = false;

  const formatted = parts.map((part) => {
    if (part.type === "fraction") {
      return fraction;
    }

    if (part.type === "decimal") {
      decimalInserted = true;
    }

    return part.value;
  });

  if (precision > 0 && !decimalInserted) {
    const decimalPart = new Intl.NumberFormat(
      locale,
    ).formatToParts(1.1).find(
      (part) => part.type === "decimal",
    );

    const decimalSeparator =
      decimalPart?.value ?? ".";

    const lastIntegerIndex = formatted.reduce(
      (last, part, index) =>
        parts[index]?.type === "integer"
          ? index
          : last,
      -1,
    );

    if (lastIntegerIndex >= 0) {
      formatted.splice(
        lastIntegerIndex + 1,
        0,
        decimalSeparator,
        fraction,
      );
    }
  }

  let output = formatted.join("");

  if (negative) {
    const minusSign = new Intl.NumberFormat(
      locale,
    ).formatToParts(-1).find(
      (part) => part.type === "minusSign",
    )?.value ?? "-";

    output = minusSign + output;
  }

  return output;
}

/**
 * Validate that a monetary amount meets a minimum.
 */
export function assertMinimumMoney(
  money: Money,
  minimum: Money,
): void {
  if (compareMoney(money, minimum) < 0) {
    throw new MoneyError(
      "Amount is below the permitted minimum.",
      "AMOUNT_BELOW_MINIMUM",
    );
  }
}

/**
 * Validate that a monetary amount does not exceed
 * a permitted maximum.
 */
export function assertMaximumMoney(
  money: Money,
  maximum: Money,
): void {
  if (compareMoney(money, maximum) > 0) {
    throw new MoneyError(
      "Amount exceeds the permitted maximum.",
      "AMOUNT_ABOVE_MAXIMUM",
    );
  }
}

/**
 * Convert an integer minor-unit amount into a
 * safe JavaScript number only when explicitly needed
 * by an external integration.
 *
 * Financial calculations must not use this result.
 */
export function toSafeMinorUnitNumber(
  money: Money,
): number {
  const value = Number(money.amountMinor);

  if (!Number.isSafeInteger(value)) {
    throw new MoneyError(
      "Amount exceeds JavaScript's safe integer range.",
      "MONEY_NUMBER_OVERFLOW",
    );
  }

  return value;
}

/**
 * Identify money-related validation errors.
 */
export function isMoneyError(
  error: unknown,
): error is MoneyError {
  return error instanceof MoneyError;
}
