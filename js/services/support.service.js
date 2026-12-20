import { invokeAuthenticatedFunction } from "./edge-functions.js";
import { getSupabaseClient } from "../supabase.js";
import { getRuntimeConfig } from "../config.js";

const CATEGORIES = new Set([
  "account","payments","airtime_data","bill_payments","digital_gifts",
  "physical_surprises","marketplace","delivery","rewards","referrals",
  "travel","mobility","merchant","partner","corporate_gifting",
  "technical","complaint","suggestion","other",
]);

export const SUPPORT_CATEGORIES = Object.freeze([
  { value: "account", label: "Account and sign-in" },
  { value: "payments", label: "Payments and funding" },
  { value: "airtime_data", label: "Airtime and data" },
  { value: "bill_payments", label: "Electricity, TV and bills" },
  { value: "digital_gifts", label: "Rewario Gifts" },
  { value: "physical_surprises", label: "Rewario Surprises and delivery" },
  { value: "marketplace", label: "Marketplace and products" },
  { value: "corporate_gifting", label: "Corporate gifting" },
  { value: "technical", label: "Website or app problem" },
  { value: "complaint", label: "Complaint" },
  { value: "suggestion", label: "Suggestion" },
  { value: "other", label: "Other enquiry" },
]);

export async function createSupportTicket(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("Support case details are required.");
  }
  if (!CATEGORIES.has(input.category)) {
    throw new TypeError("Choose a valid support category.");
  }
  return invokeAuthenticatedFunction("support-tickets", input);
}

export async function listSupportTickets({ limit = 20, offset = 0 } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50 ||
      !Number.isInteger(offset) || offset < 0 || offset > 10000) {
    throw new RangeError("Invalid support case page.");
  }

  const client = getSupabaseClient();
  const { data: sessionData, error: sessionError } = await client.auth.getSession();
  const token = sessionData?.session?.access_token;
  if (sessionError || !token) {
    throw new Error("Please sign in to view your support cases.");
  }

  const config = getRuntimeConfig();
  const origin = new URL(config.supabaseUrl);
  if (origin.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(origin.hostname)) {
    throw new Error("The support service connection is not secure.");
  }
  const url = new URL("/functions/v1/support-tickets", origin.origin);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("offset", String(offset));

  const response = await fetch(url.href, {
    method: "GET",
    headers: { Authorization: "Bearer " + token },
    cache: "no-store",
    credentials: "omit",
  });
  let payload;
  try { payload = await response.json(); } catch {
    throw new Error("The support service returned an unreadable response.");
  }
  if (!response.ok || payload?.success !== true ||
      !Array.isArray(payload?.data?.tickets)) {
    throw new Error(payload?.message || "Support cases could not be loaded.");
  }
  return payload.data;
}

export async function replyToSupportTicket(ticketId, message) {
  if (typeof ticketId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ticketId)) {
    throw new TypeError("A valid support case is required.");
  }
  if (typeof message !== "string" || message.trim().length < 2 || message.trim().length > 4000) {
    throw new TypeError("Enter a reply between 2 and 4,000 characters.");
  }
  return invokeAuthenticatedFunction("support-ticket-messages", {
    ticket_id: ticketId,
    message: message.trim(),
  });
}
