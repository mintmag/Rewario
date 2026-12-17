
/**
 * REWARIO — SHARED EDGE FUNCTION VALIDATION
 *
 * File: supabase/functions/_shared/validation.ts
 *
 * Responsibilities:
 * - Standardised validation errors.
 * - Request body validation.
 * - String and numeric validation.
 * - UUID validation.
 * - Email and telephone validation.
 * - Currency validation.
 * - Date/time validation.
 * - Enum and boolean validation.
 * - Object and array validation.
 * - Unknown property rejection.
 *
 * Security:
 * All validation is performed server-side.
 * Never rely exclusively on frontend validation.
 */

// ============================================================
// 1. SHARED TYPES
// ============================================================

export type JsonObject = Record<string, unknown>;

export interface ValidationIssue {
  path: string;
  message: string;
}

export interface StringValidationOptions {
  minLength?: number;
  maxLength?: number;
  trim?: boolean;
  pattern?: RegExp;
}

export interface NumberValidationOptions {
  minimum?: number;
  maximum?: number;
  allowZero?: boolean;
}


// ============================================================
// 2. STANDARD VALIDATION ERROR
// ============================================================

export class ValidationError extends Error {
  public readonly issues: ValidationIssue[];

  constructor(
    message: string,
    issues: ValidationIssue[] = [],
  ) {
    super(message);

    this.name = "ValidationError";
    this.issues = issues;
  }
}


// ============================================================
// 3. BASIC TYPE CHECKS
// ============================================================

export function isRecord(
  value: unknown,
): value is JsonObject {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value)
  );
}


export function assertObject(
  value: unknown,
  path = "body",
): asserts value is JsonObject {
  if (!isRecord(value)) {
    throw new ValidationError(
      "A valid object is required.",
      [
        {
          path,
          message: "Expected an object.",
        },
      ],
    );
  }
}


export function assertArray(
  value: unknown,
  path = "body",
): asserts value is unknown[] {
  if (!Array.isArray(value)) {
    throw new ValidationError(
      "A valid array is required.",
      [
        {
          path,
          message: "Expected an array.",
        },
      ],
    );
  }
}


// ============================================================
// 4. REQUIRED AND OPTIONAL STRING VALIDATION
// ============================================================

export function validateString(
  value: unknown,
  path: string,
  options: StringValidationOptions = {},
): string {
  if (typeof value !== "string") {
    throw new ValidationError(
      "Invalid string value.",
      [
        {
          path,
          message: "A string value is required.",
        },
      ],
    );
  }

  const result = options.trim === false
    ? value
    : value.trim();

  const minLength = options.minLength ?? 0;
  const maxLength = options.maxLength ?? 10000;

  if (result.length < minLength) {
    throw new ValidationError(
      "String is too short.",
      [
        {
          path,
          message: `Minimum length is ${minLength}.`,
        },
      ],
    );
  }

  if (result.length > maxLength) {
    throw new ValidationError(
      "String is too long.",
      [
        {
          path,
          message: `Maximum length is ${maxLength}.`,
        },
      ],
    );
  }

  if (
    options.pattern &&
    !options.pattern.test(result)
  ) {
    throw new ValidationError(
      "Invalid string format.",
      [
        {
          path,
          message: "The supplied value has an invalid format.",
        },
      ],
    );
  }

  return result;
}


export function requiredString(
  object: JsonObject,
  key: string,
  options: StringValidationOptions = {},
): string {
  return validateString(
    object[key],
    key,
    {
      minLength: 1,
      ...options,
    },
  );
}


export function optionalString(
  object: JsonObject,
  key: string,
  options: StringValidationOptions = {},
): string | undefined {
  const value = object[key];

  if (value === undefined || value === null) {
    return undefined;
  }

  if (value === "") {
    return undefined;
  }

  return validateString(
    value,
    key,
    options,
  );
}


// ============================================================
// 5. UUID VALIDATION
// ============================================================

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;


export function isValidUuid(
  value: unknown,
): value is string {
  return (
    typeof value === "string" &&
    UUID_PATTERN.test(value)
  );
}


export function requiredUuid(
  object: JsonObject,
  key: string,
): string {
  const value = object[key];

  if (!isValidUuid(value)) {
    throw new ValidationError(
      "Invalid identifier.",
      [
        {
          path: key,
          message: "A valid UUID is required.",
        },
      ],
    );
  }

  return value;
}


export function optionalUuid(
  object: JsonObject,
  key: string,
): string | undefined {
  const value = object[key];

  if (value === undefined || value === null || value === "") {
    return undefined;
  }

  if (!isValidUuid(value)) {
    throw new ValidationError(
      "Invalid identifier.",
      [
        {
          path: key,
          message: "A valid UUID is required.",
        },
      ],
    );
  }

  return value;
}


// ============================================================
// 6. EMAIL VALIDATION
// ============================================================

const EMAIL_PATTERN =
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/;


export function isValidEmail(
  value: unknown,
): value is string {
  return (
    typeof value === "string" &&
    value.length <= 254 &&
    EMAIL_PATTERN.test(value)
  );
}


export function requiredEmail(
  object: JsonObject,
  key: string,
): string {
  const value = requiredString(
    object,
    key,
    {
      maxLength: 254,
    },
  );

  if (!isValidEmail(value)) {
    throw new ValidationError(
      "Invalid email address.",
      [
        {
          path: key,
          message: "Enter a valid email address.",
        },
      ],
    );
  }

  return value.toLowerCase();
}


export function optionalEmail(
  object: JsonObject,
  key: string,
): string | undefined {
  const value = optionalString(
    object,
    key,
    {
      maxLength: 254,
    },
  );

  if (value === undefined) {
    return undefined;
  }

  if (!isValidEmail(value)) {
    throw new ValidationError(
      "Invalid email address.",
      [
        {
          path: key,
          message: "Enter a valid email address.",
        },
      ],
    );
  }

  return value.toLowerCase();
}


// ============================================================
// 7. TELEPHONE NUMBER VALIDATION
// ============================================================

const PHONE_PATTERN =
  /^\+[1-9]\d{7,14}$/;


export function isValidPhoneNumber(
  value: unknown,
): value is string {
  return (
    typeof value === "string" &&
    PHONE_PATTERN.test(value)
  );
}


export function requiredPhoneNumber(
  object: JsonObject,
  key: string,
): string {
  const value = requiredString(
    object,
    key,
    {
      maxLength: 16,
    },
  );

  if (!isValidPhoneNumber(value)) {
    throw new ValidationError(
      "Invalid telephone number.",
      [
        {
          path: key,
          message:
            "Use international format, for example +2348012345678.",
        },
      ],
    );
  }

  return value;
}


export function optionalPhoneNumber(
  object: JsonObject,
  key: string,
): string | undefined {
  const value = optionalString(
    object,
    key,
    {
      maxLength: 16,
    },
  );

  if (value === undefined) {
    return undefined;
  }

  if (!isValidPhoneNumber(value)) {
    throw new ValidationError(
      "Invalid telephone number.",
      [
        {
          path: key,
          message: "Use a valid international telephone number.",
        },
      ],
    );
  }

  return value;
}


// ============================================================
// 8. CURRENCY VALIDATION
// ============================================================

const CURRENCY_PATTERN = /^[A-Z]{3}$/;


export function isValidCurrencyCode(
  value: unknown,
): value is string {
  return (
    typeof value === "string" &&
    CURRENCY_PATTERN.test(value)
  );
}


export function requiredCurrencyCode(
  object: JsonObject,
  key = "currency_code",
): string {
  const value = requiredString(
    object,
    key,
    {
      minLength: 3,
      maxLength: 3,
    },
  ).toUpperCase();

  if (!isValidCurrencyCode(value)) {
    throw new ValidationError(
      "Invalid currency code.",
      [
        {
          path: key,
          message: "A three-letter currency code is required.",
        },
      ],
    );
  }

  return value;
}


// ============================================================
// 9. INTEGER AND FINANCIAL VALUE VALIDATION
// ============================================================

export function validateSafeInteger(
  value: unknown,
  path: string,
  options: NumberValidationOptions = {},
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value)
  ) {
    throw new ValidationError(
      "Invalid integer value.",
      [
        {
          path,
          message: "A safe integer is required.",
        },
      ],
    );
  }

  const minimum = options.minimum ?? 0;
  const maximum = options.maximum ?? Number.MAX_SAFE_INTEGER;

  if (value < minimum) {
    throw new ValidationError(
      "Integer is below the permitted minimum.",
      [
        {
          path,
          message: `Minimum permitted value is ${minimum}.`,
        },
      ],
    );
  }

  if (value > maximum) {
    throw new ValidationError(
      "Integer exceeds the permitted maximum.",
      [
        {
          path,
          message: `Maximum permitted value is ${maximum}.`,
        },
      ],
    );
  }

  if (!options.allowZero && value === 0) {
    throw new ValidationError(
      "Zero is not permitted.",
      [
        {
          path,
          message: "Value must be greater than zero.",
        },
      ],
    );
  }

  return value;
}


export function requiredPositiveInteger(
  object: JsonObject,
  key: string,
  maximum = Number.MAX_SAFE_INTEGER,
): number {
  return validateSafeInteger(
    object[key],
    key,
    {
      minimum: 1,
      maximum,
    },
  );
}


export function requiredNonNegativeInteger(
  object: JsonObject,
  key: string,
  maximum = Number.MAX_SAFE_INTEGER,
): number {
  return validateSafeInteger(
    object[key],
    key,
    {
      minimum: 0,
      maximum,
      allowZero: true,
    },
  );
}


export function requiredMinorAmount(
  object: JsonObject,
  key = "amount_minor",
): number {
  return requiredPositiveInteger(
    object,
    key,
    Number.MAX_SAFE_INTEGER,
  );
}


// ============================================================
// 10. BOOLEAN VALIDATION
// ============================================================

export function requiredBoolean(
  object: JsonObject,
  key: string,
): boolean {
  const value = object[key];

  if (typeof value !== "boolean") {
    throw new ValidationError(
      "Invalid boolean value.",
      [
        {
          path: key,
          message: "A true or false value is required.",
        },
      ],
    );
  }

  return value;
}


export function optionalBoolean(
  object: JsonObject,
  key: string,
): boolean | undefined {
  const value = object[key];

  if (value === undefined || value === null) {
    return undefined;
  }

  if (typeof value !== "boolean") {
    throw new ValidationError(
      "Invalid boolean value.",
      [
        {
          path: key,
          message: "A true or false value is required.",
        },
      ],
    );
  }

  return value;
}


// ============================================================
// 11. ENUM VALIDATION
// ============================================================

export function requiredEnum<T extends string>(
  object: JsonObject,
  key: string,
  allowedValues: readonly T[],
): T {
  const value = object[key];

  if (
    typeof value !== "string" ||
    !allowedValues.includes(value as T)
  ) {
    throw new ValidationError(
      "Invalid selection.",
      [
        {
          path: key,
          message: `Allowed values: ${allowedValues.join(", ")}.`,
        },
      ],
    );
  }

  return value as T;
}


// ============================================================
// 12. DATE AND TIME VALIDATION
// ============================================================

export function requiredIsoDateTime(
  object: JsonObject,
  key: string,
): string {
  const value = requiredString(
    object,
    key,
    {
      maxLength: 40,
    },
  );

  const isoPattern =
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

  if (
    !isoPattern.test(value) ||
    !Number.isFinite(Date.parse(value))
  ) {
    throw new ValidationError(
      "Invalid date and time.",
      [
        {
          path: key,
          message: "A valid ISO 8601 date-time is required.",
        },
      ],
    );
  }

  return value;
}


// ============================================================
// 13. URL VALIDATION
// ============================================================

export function requiredHttpsUrl(
  object: JsonObject,
  key: string,
): string {
  const value = requiredString(
    object,
    key,
    {
      maxLength: 2048,
    },
  );

  let parsedUrl: URL;

  try {
    parsedUrl = new URL(value);
  } catch {
    throw new ValidationError(
      "Invalid URL.",
      [
        {
          path: key,
          message: "A valid URL is required.",
        },
      ],
    );
  }

  if (parsedUrl.protocol !== "https:") {
    throw new ValidationError(
      "Insecure URL.",
      [
        {
          path: key,
          message: "Only HTTPS URLs are permitted.",
        },
      ],
    );
  }

  return parsedUrl.toString();
}


// ============================================================
// 14. UNKNOWN PROPERTY PROTECTION
// ============================================================

export function assertAllowedKeys(
  object: JsonObject,
  allowedKeys: readonly string[],
): void {
  const allowed = new Set(allowedKeys);

  const unknownKeys = Object.keys(object).filter(
    (key) => !allowed.has(key),
  );

  if (unknownKeys.length > 0) {
    throw new ValidationError(
      "Request contains unsupported properties.",
      unknownKeys.map((key) => ({
        path: key,
        message: "This property is not permitted.",
      })),
    );
  }
}


// ============================================================
// 15. ARRAY VALIDATION
// ============================================================

export function validateArray<T>(
  value: unknown,
  path: string,
  validator: (item: unknown, index: number) => T,
  maximumItems = 100,
): T[] {
  if (!Array.isArray(value)) {
    throw new ValidationError(
      "Invalid array.",
      [
        {
          path,
          message: "An array is required.",
        },
      ],
    );
  }

  if (value.length > maximumItems) {
    throw new ValidationError(
      "Too many array items.",
      [
        {
          path,
          message: `Maximum allowed items: ${maximumItems}.`,
        },
      ],
    );
  }

  return value.map((item, index) =>
    validator(item, index)
  );
}


// ============================================================
// 16. JSON REQUEST BODY VALIDATION
// ============================================================

export async function parseJsonRequest(
  request: Request,
  maximumBytes = 1024 * 1024,
): Promise<JsonObject> {

  const contentType =
    request.headers.get("content-type") ?? "";

  if (
    !contentType
      .toLowerCase()
      .startsWith("application/json")
  ) {
    throw new ValidationError(
      "Unsupported request content type.",
      [
        {
          path: "headers.content-type",
          message: "Content-Type must be application/json.",
        },
      ],
    );
  }


  const contentLength =
    request.headers.get("content-length");

  if (contentLength !== null) {
    const declaredLength = Number(contentLength);

    if (
      !Number.isSafeInteger(declaredLength) ||
      declaredLength < 0 ||
      declaredLength > maximumBytes
    ) {
      throw new ValidationError(
        "Request body is too large.",
        [
          {
            path: "body",
            message: "Request body exceeds the permitted size.",
          },
        ],
      );
    }
  }


  let bytes: Uint8Array;

  try {
    bytes = new Uint8Array(
      await request.arrayBuffer(),
    );
  } catch {
    throw new ValidationError(
      "Unable to read request body.",
      [
        {
          path: "body",
          message: "Request body could not be read.",
        },
      ],
    );
  }


  if (bytes.byteLength > maximumBytes) {
    throw new ValidationError(
      "Request body is too large.",
      [
        {
          path: "body",
          message: "Request body exceeds the permitted size.",
        },
      ],
    );
  }


  if (bytes.byteLength === 0) {
    throw new ValidationError(
      "Request body is empty.",
      [
        {
          path: "body",
          message: "A JSON request body is required.",
        },
      ],
    );
  }


  let decoded: string;

  try {
    decoded = new TextDecoder(
      "utf-8",
      {
        fatal: true,
      },
    ).decode(bytes);
  } catch {
    throw new ValidationError(
      "Invalid request encoding.",
      [
        {
          path: "body",
          message: "Request body must contain valid UTF-8.",
        },
      ],
    );
  }


  let parsed: unknown;

  try {
    parsed = JSON.parse(decoded);
  } catch {
    throw new ValidationError(
      "Malformed JSON request.",
      [
        {
          path: "body",
          message: "Request body must contain valid JSON.",
        },
      ],
    );
  }


  assertObject(parsed, "body");

  return parsed;
}


// ============================================================
// 17. REQUIRED FIELD VALIDATION
// ============================================================

export function assertRequiredFields(
  object: JsonObject,
  requiredFields: readonly string[],
): void {
  const missingFields = requiredFields.filter(
    (field) =>
      object[field] === undefined ||
      object[field] === null ||
      object[field] === "",
  );

  if (missingFields.length > 0) {
    throw new ValidationError(
      "Required fields are missing.",
      missingFields.map((field) => ({
        path: field,
        message: "This field is required.",
      })),
    );
  }
}


// ============================================================
// 18. EXPORT COMPLETE
// ============================================================
