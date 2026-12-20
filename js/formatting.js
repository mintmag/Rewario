const DEFAULT_LOCALE = "en-NG";
export function formatMoney(amountMinor, currencyCode = "NGN", options = {}) {
  if (!Number.isSafeInteger(amountMinor)) throw new TypeError("Money must be an integer in minor units.");
  if (!/^[A-Z]{3}$/.test(currencyCode)) throw new TypeError("A valid ISO currency code is required.");
  const locale = options.locale || DEFAULT_LOCALE;
  const currencyExponent = new Intl.NumberFormat(locale, { style: "currency", currency: currencyCode }).resolvedOptions().maximumFractionDigits;
  const exponent = Number.isInteger(options.exponent) ? options.exponent : currencyExponent;
  if (exponent < 0 || exponent > 4) throw new RangeError("Currency exponent must be between 0 and 4.");
  return new Intl.NumberFormat(locale, {style:"currency",currency:currencyCode,minimumFractionDigits:exponent,maximumFractionDigits:exponent}).format(amountMinor / (10 ** exponent));
}
export function formatNaira(amountKobo, options = {}) { return formatMoney(amountKobo, "NGN", options); }
export function formatDate(value, options = {}) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return options.invalidLabel || "Date unavailable";
  return new Intl.DateTimeFormat(options.locale || DEFAULT_LOCALE, {dateStyle:options.dateStyle || "medium", ...(options.timeStyle ? {timeStyle:options.timeStyle} : {}), ...(options.timeZone ? {timeZone:options.timeZone} : {})}).format(date);
}
export function formatReference(value) { return typeof value === "string" ? value.trim().toUpperCase() : ""; }
