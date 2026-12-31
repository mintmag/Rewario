export function normalizeText(value, maxLength = 5000) { return typeof value === "string" ? value.trim().replace(/\s+/g, " ").slice(0, maxLength) : ""; }
export function isValidEmail(value) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalizeText(value, 254)); }
export function normalizeNigeriaPhone(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  let digits = String(value).replace(/\D/g, "");
  if (digits.startsWith("0") && digits.length === 11) digits = "234" + digits.slice(1);
  return digits.startsWith("234") && digits.length === 13 ? "+" + digits : null;
}
export function isPositiveMinorAmount(value, maximum = Number.MAX_SAFE_INTEGER) { return Number.isSafeInteger(value) && value > 0 && value <= maximum; }
export function validateRequiredText(value, label = "This field", maxLength = 500) {
  const normalized = normalizeText(value, maxLength);
  return normalized ? {valid:true,value:normalized,error:null} : {valid:false,value:"",error:label + " is required."};
}
