import { createHash, createHmac } from "node:crypto";

type TextEncoding = "utf8" | "base64" | "base64url" | "hex" | "latin1";

/** An object would become "[object Object]", and its hash would look valid. */
function requireText(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") {
    throw new Error("The value is not text. Turn objects into text first, for example with JSON.stringify");
  }
  return String(value);
}

/** Without this check, Intl formats an unknown locale with the server's default locale. */
function requireLocale(locale: string, supported: string[]): string {
  if (supported.length === 0) throw new Error(`The locale "${locale}" is not supported`);
  return locale;
}

/** CognigyScript fields arrive as text: "1234.5" is a number, "" or "1.234,50" is not. */
export function formatNumberValue(
  value: unknown,
  locale: string,
  options: Intl.NumberFormatOptions = {},
  currency?: string
): string {
  const number = Number(requireText(value).trim() || NaN);
  if (!Number.isFinite(number)) throw new Error(`"${value}" is not a number`);
  const allOptions: Intl.NumberFormatOptions = currency ? { ...options, style: "currency", currency } : options;
  return new Intl.NumberFormat(requireLocale(locale, Intl.NumberFormat.supportedLocalesOf(locale)), allOptions).format(number);
}

/**
 * `value` is a timestamp in milliseconds or an ISO date. A number is always a timestamp. Text that is a whole
 * number is a timestamp too, except four digits: "2026" is a year in ISO 8601.
 */
export function formatDateValue(value: unknown, locale: string, options: Intl.DateTimeFormatOptions = {}): string {
  const text = requireText(value).trim();
  const isTimestamp = typeof value === "number" || (/^-?\d+$/.test(text) && !/^\d{4}$/.test(text));
  const date = new Date(isTimestamp ? Number(text) : text);
  if (text === "" || Number.isNaN(date.getTime())) throw new Error(`"${value}" is not a date`);
  return new Intl.DateTimeFormat(requireLocale(locale, Intl.DateTimeFormat.supportedLocalesOf(locale)), options).format(date);
}

export function convertText(text: unknown, from: TextEncoding, to: TextEncoding): string {
  return Buffer.from(requireText(text), from).toString(to);
}

export function hashText(text: unknown, algorithm: string, output: "hex" | "base64" | "base64url", secret?: string): string {
  const hash = secret === undefined ? createHash(algorithm) : createHmac(algorithm, secret);
  return hash.update(requireText(text), "utf8").digest(output);
}
