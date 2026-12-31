
/**
 * Rewario — Shared Regional Infrastructure
 *
 * File:
 * supabase/functions/_shared/regional.ts
 *
 * Responsibilities:
 * - Maintain supported country configurations.
 * - Resolve country and currency information.
 * - Validate regional phone numbers.
 * - Provide locale and timezone defaults.
 * - Enforce country activation status.
 * - Provide regional operational configuration.
 *
 * This module does not perform currency conversion,
 * payment processing, geolocation or address verification.
 */

export const SUPPORTED_COUNTRY_CODES = [
  "NG",
  "GH",
  "GB",
  "US",
  "KE",
  "ZA",
] as const;

export type CountryCode =
  (typeof SUPPORTED_COUNTRY_CODES)[number];

export type RegionalActivationStatus =
  | "active"
  | "coming_soon"
  | "inactive";

export interface RegionalPhoneConfiguration {
  callingCode: string;
  nationalNumberLength: number[];
  mobilePattern: RegExp;
}

export interface RegionalConfiguration {
  countryCode: CountryCode;
  countryName: string;
  currency: string;
  currencyMinorUnit: number;
  defaultLocale: string;
  supportedLocales: string[];
  timezone: string;
  phone: RegionalPhoneConfiguration;
  activationStatus: RegionalActivationStatus;
  paymentProviderConfigurationRequired: boolean;
  requiresRegionalSupport: boolean;
}

export class RegionalError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    code = "REGIONAL_ERROR",
    status = 400,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "RegionalError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/**
 * Application-level country configuration.
 *
 * Only Nigeria is active at initial launch.
 * Other countries are configuration placeholders,
 * not authorization to process transactions there.
 */
export const REGIONAL_CONFIGURATIONS:
  Record<CountryCode, RegionalConfiguration> = {
    NG: {
      countryCode: "NG",
      countryName: "Nigeria",
      currency: "NGN",
      currencyMinorUnit: 2,
      defaultLocale: "en-NG",
      supportedLocales: ["en-NG"],
      timezone: "Africa/Lagos",
      phone: {
        callingCode: "+234",
        nationalNumberLength: [10],
        mobilePattern: /^[789][01]\d{8}$/,
      },
      activationStatus: "active",
      paymentProviderConfigurationRequired: true,
      requiresRegionalSupport: true,
    },

    GH: {
      countryCode: "GH",
      countryName: "Ghana",
      currency: "GHS",
      currencyMinorUnit: 2,
      defaultLocale: "en-GH",
      supportedLocales: ["en-GH"],
      timezone: "Africa/Accra",
      phone: {
        callingCode: "+233",
        nationalNumberLength: [9],
        mobilePattern: /^[235]\d{8}$/,
      },
      activationStatus: "coming_soon",
      paymentProviderConfigurationRequired: true,
      requiresRegionalSupport: true,
    },

    GB: {
      countryCode: "GB",
      countryName: "United Kingdom",
      currency: "GBP",
      currencyMinorUnit: 2,
      defaultLocale: "en-GB",
      supportedLocales: ["en-GB"],
      timezone: "Europe/London",
      phone: {
        callingCode: "+44",
        nationalNumberLength: [10],
        mobilePattern: /^[1-9]\d{9}$/,
      },
      activationStatus: "coming_soon",
      paymentProviderConfigurationRequired: true,
      requiresRegionalSupport: true,
    },

    US: {
      countryCode: "US",
      countryName: "United States",
      currency: "USD",
      currencyMinorUnit: 2,
      defaultLocale: "en-US",
      supportedLocales: ["en-US"],
      timezone: "America/New_York",
      phone: {
        callingCode: "+1",
        nationalNumberLength: [10],
        mobilePattern: /^[2-9]\d{9}$/,
      },
      activationStatus: "coming_soon",
      paymentProviderConfigurationRequired: true,
      requiresRegionalSupport: true,
    },

    KE: {
      countryCode: "KE",
      countryName: "Kenya",
      currency: "KES",
      currencyMinorUnit: 2,
      defaultLocale: "en-KE",
      supportedLocales: ["en-KE"],
      timezone: "Africa/Nairobi",
      phone: {
        callingCode: "+254",
        nationalNumberLength: [9],
        mobilePattern: /^[17]\d{8}$/,
      },
      activationStatus: "coming_soon",
      paymentProviderConfigurationRequired: true,
      requiresRegionalSupport: true,
    },

    ZA: {
      countryCode: "ZA",
      countryName: "South Africa",
      currency: "ZAR",
      currencyMinorUnit: 2,
      defaultLocale: "en-ZA",
      supportedLocales: ["en-ZA"],
      timezone: "Africa/Johannesburg",
      phone: {
        callingCode: "+27",
        nationalNumberLength: [9],
        mobilePattern: /^[1-8]\d{8}$/,
      },
      activationStatus: "coming_soon",
      paymentProviderConfigurationRequired: true,
      requiresRegionalSupport: true,
    },
  };

/**
 * Determines whether a country code is supported.
 */
export function isSupportedCountryCode(
  value: unknown,
): value is CountryCode {
  return typeof value === "string" &&
    (SUPPORTED_COUNTRY_CODES as readonly string[]).includes(value);
}

/**
 * Retrieves a country configuration.
 */
export function getRegionalConfiguration(
  countryCode: CountryCode,
): RegionalConfiguration {
  const configuration = REGIONAL_CONFIGURATIONS[countryCode];

  if (!configuration) {
    throw new RegionalError(
      "Regional configuration was not found.",
      "REGIONAL_CONFIGURATION_NOT_FOUND",
      404,
    );
  }

  return configuration;
}

/**
 * Safely retrieves a configuration from an unknown country code.
 */
export function findRegionalConfiguration(
  countryCode: string,
): RegionalConfiguration | null {
  const normalized = countryCode.trim().toUpperCase();

  if (!isSupportedCountryCode(normalized)) {
    return null;
  }

  return getRegionalConfiguration(normalized);
}

/**
 * Returns whether a country is enabled for production operations.
 */
export function isCountryActive(
  countryCode: CountryCode,
): boolean {
  return getRegionalConfiguration(countryCode).activationStatus ===
    "active";
}

/**
 * Requires an active country.
 */
export function requireActiveCountry(
  countryCode: CountryCode,
): RegionalConfiguration {
  const configuration = getRegionalConfiguration(countryCode);

  if (configuration.activationStatus !== "active") {
    throw new RegionalError(
      `${configuration.countryName} is not yet available on Rewario.`,
      "COUNTRY_NOT_ACTIVE",
      403,
      { countryCode },
    );
  }

  return configuration;
}

/**
 * Returns the configured currency for a country.
 */
export function getRegionalCurrency(
  countryCode: CountryCode,
): string {
  return getRegionalConfiguration(countryCode).currency;
}

/**
 * Returns the default locale for a country.
 */
export function getRegionalLocale(
  countryCode: CountryCode,
): string {
  return getRegionalConfiguration(countryCode).defaultLocale;
}

/**
 * Returns the configured timezone for a country.
 */
export function getRegionalTimezone(
  countryCode: CountryCode,
): string {
  return getRegionalConfiguration(countryCode).timezone;
}

/**
 * Validates a phone number in international E.164 format.
 *
 * This validates format only. It does not verify ownership,
 * carrier availability or whether the number can receive messages.
 */
export function validateInternationalPhoneNumber(
  phoneNumber: string,
  countryCode: CountryCode,
): boolean {
  const configuration = getRegionalConfiguration(countryCode);

  if (!phoneNumber.startsWith(configuration.phone.callingCode)) {
    return false;
  }

  if (!/^\+[1-9]\d{7,14}$/.test(phoneNumber)) {
    return false;
  }

  const nationalNumber = phoneNumber.slice(
    configuration.phone.callingCode.length,
  );

  if (
    !configuration.phone.nationalNumberLength.includes(
      nationalNumber.length,
    )
  ) {
    return false;
  }

  return configuration.phone.mobilePattern.test(nationalNumber);
}

/**
 * Normalizes a local national phone number into E.164 format.
 *
 * The input must contain only the national number.
 * International prefixes and trunk prefixes must be handled
 * by a dedicated phone-number library where necessary.
 */
export function normalizeNationalPhoneNumber(
  nationalNumber: string,
  countryCode: CountryCode,
): string {
  const configuration = getRegionalConfiguration(countryCode);

  const normalized = nationalNumber.replace(/[\s()-]/g, "");

  if (!/^\d+$/.test(normalized)) {
    throw new RegionalError(
      "Phone number contains invalid characters.",
      "INVALID_PHONE_NUMBER",
    );
  }

  if (
    !configuration.phone.nationalNumberLength.includes(
      normalized.length,
    ) ||
    !configuration.phone.mobilePattern.test(normalized)
  ) {
    throw new RegionalError(
      "Phone number does not match the configured national format.",
      "INVALID_PHONE_NUMBER",
    );
  }

  return `${configuration.phone.callingCode}${normalized}`;
}

/**
 * Determines whether a locale is supported in a country.
 */
export function isRegionalLocaleSupported(
  locale: string,
  countryCode: CountryCode,
): boolean {
  return getRegionalConfiguration(countryCode)
    .supportedLocales
    .includes(locale);
}

/**
 * Returns all currently active countries.
 */
export function getActiveCountries(): RegionalConfiguration[] {
  return SUPPORTED_COUNTRY_CODES
    .map((code) => REGIONAL_CONFIGURATIONS[code])
    .filter((configuration) =>
      configuration.activationStatus === "active"
    );
}

/**
 * Returns countries that are configured but not active.
 */
export function getUpcomingCountries(): RegionalConfiguration[] {
  return SUPPORTED_COUNTRY_CODES
    .map((code) => REGIONAL_CONFIGURATIONS[code])
    .filter((configuration) =>
      configuration.activationStatus === "coming_soon"
    );
}

/**
 * Determines whether a currency is the configured local
 * currency for the supplied country.
 */
export function isLocalCurrency(
  currency: string,
  countryCode: CountryCode,
): boolean {
  return getRegionalConfiguration(countryCode).currency ===
    currency.toUpperCase();
}

/**
 * Identifies regional errors.
 */
export function isRegionalError(
  error: unknown,
): error is RegionalError {
  return error instanceof RegionalError;
}
