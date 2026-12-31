/**
 * Rewario Concierge — deterministic advisory rules.
 *
 * This is application logic, not a trained language model. It must never
 * invent catalogue items, prices, inventory, merchant availability or delivery.
 */

export type ConciergeMode = "digital_gift" | "physical_surprise";

export interface ConciergeInput {
  mode: ConciergeMode;
  occasion: string;
  relationship: string;
  recipientInterests: string[];
  requestText: string;
  budgetNaira: number | null;
  location: { state: string; city: string };
  priority: "flexibility" | "presentation" | "personalisation" | "convenience" | "not_sure";
}

export interface ConciergeInventory {
  publishedMarketplaceProducts: number;
  publishedPhysicalCardDesigns: number;
  availablePhysicalPrintOptions: number;
  availablePhysicalPackagingOptions: number;
}

export interface ConciergeAdvice {
  mode: ConciergeMode;
  headline: string;
  summary: string;
  recommendations: Array<{ title: string; detail: string; reason: string }>;
  catalogue: ConciergeInventory;
  limitations: string[];
  nextStep: string;
  budget: { amountNaira: number | null; formatted: string | null };
  advisoryOnly: true;
}

export class ConciergeValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConciergeValidationError";
  }
}

function boundedText(value: unknown, label: string, maximum: number): string {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string") throw new ConciergeValidationError(label + " must be text.");
  const result = value.trim();
  if (result.length > maximum) throw new ConciergeValidationError(label + " is too long.");
  return result;
}

export function parseConciergeInput(value: unknown): ConciergeInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ConciergeValidationError("A valid Concierge request is required.");
  }
  const body = value as Record<string, unknown>;
  const allowed = new Set(["mode", "occasion", "relationship", "recipient_interests", "request_text", "budget_naira", "state", "city", "priority"]);
  if (Object.keys(body).some((key) => !allowed.has(key))) {
    throw new ConciergeValidationError("The Concierge request contains unsupported fields.");
  }
  if (body.mode !== "digital_gift" && body.mode !== "physical_surprise") {
    throw new ConciergeValidationError("Choose either a digital gift or a physical surprise.");
  }
  let budgetNaira: number | null = null;
  if (body.budget_naira !== undefined && body.budget_naira !== null && body.budget_naira !== "") {
    const amount = typeof body.budget_naira === "number" ? body.budget_naira :
      typeof body.budget_naira === "string" && /^\d{1,9}(?:\.\d{1,2})?$/.test(body.budget_naira.trim()) ? Number(body.budget_naira) : NaN;
    if (!Number.isFinite(amount) || amount <= 0 || !Number.isSafeInteger(Math.round(amount * 100))) {
      throw new ConciergeValidationError("Enter a positive budget amount, or leave it blank.");
    }
    budgetNaira = Math.round(amount * 100) / 100;
  }
  const interestsRaw = body.recipient_interests;
  if (interestsRaw !== undefined && (!Array.isArray(interestsRaw) || interestsRaw.length > 8 ||
      !interestsRaw.every((item) => typeof item === "string" && item.trim().length <= 60))) {
    throw new ConciergeValidationError("Recipient interests must contain up to eight short text items.");
  }
  const requestText = boundedText(body.request_text, "Your description", 500);
  const intentText = requestText.toLowerCase();
  const inferredPriority = body.priority === undefined || body.priority === "not_sure"
    ? (/\b(flexible|let (?:them|him|her|the recipient) choose|their choice|open choice)\b/.test(intentText) ? "flexibility"
      : /\b(beautiful|presentation|luxury|elegant|impressive)\b/.test(intentText) ? "presentation"
      : /\b(personal|meaningful|heartfelt|thoughtful|custom)\b/.test(intentText) ? "personalisation"
      : /\b(quick|easy|convenient|simple|urgent)\b/.test(intentText) ? "convenience" : "not_sure")
    : body.priority;
  const inferredOccasion = boundedText(body.occasion, "Occasion", 80) || (
    /\b(birthday|born day)\b/.test(intentText) ? "Birthday"
      : /\b(anniversary)\b/.test(intentText) ? "Anniversary"
      : /\b(wedding)\b/.test(intentText) ? "Wedding"
      : /\b(graduation)\b/.test(intentText) ? "Graduation"
      : /\b(congratulat)\b/.test(intentText) ? "Congratulations"
      : /\b(thank|appreciat)\b/.test(intentText) ? "Appreciation" : ""
  );
  const inferredRelationship = boundedText(body.relationship, "Relationship", 80) || (
    intentText.match(/\b(my (?:mother|mum|mom|father|dad|sister|brother|wife|husband|partner|friend|colleague|daughter|son))\b/)?.[1] || ""
  );
  const knownInterests = ["books", "reading", "football", "music", "cooking", "travel", "fashion", "beauty", "technology", "gaming", "fitness", "art", "photography", "movies", "pets", "gardening", "sports", "cars", "coffee", "food"];
  const inferredInterests = knownInterests.filter((interest) => new RegExp("\\b" + interest + "\\b", "i").test(intentText));
  const combinedInterests = [...new Set([...(interestsRaw as string[] | undefined ?? []).map((item) => item.trim()).filter(Boolean), ...inferredInterests])].slice(0, 8);
  const priority = inferredPriority;
  if (!["flexibility", "presentation", "personalisation", "convenience", "not_sure"].includes(String(priority))) {
    throw new ConciergeValidationError("Choose a supported gifting priority.");
  }
  return Object.freeze({
    mode: body.mode,
    occasion: inferredOccasion,
    relationship: inferredRelationship,
    recipientInterests: combinedInterests,
    budgetNaira,
    location: {
      state: boundedText(body.state, "State", 80),
      city: boundedText(body.city, "City", 80),
    },
    priority: priority as ConciergeInput["priority"],
    requestText,
  });
}

function naira(amount: number): string {
  return new Intl.NumberFormat("en-NG", { style: "currency", currency: "NGN", maximumFractionDigits: 2 }).format(amount);
}

export function buildConciergeAdvice(input: ConciergeInput, inventory: ConciergeInventory): ConciergeAdvice {
  const limitations: string[] = [];
  const recommendations: ConciergeAdvice["recommendations"] = [];
  const budgetFormatted = input.budgetNaira === null ? null : naira(input.budgetNaira);

  if (input.mode === "digital_gift") {
    recommendations.push({
      title: "Give Rewario Credit, not a preselected item",
      detail: input.budgetNaira === null
        ? "Choose the amount you are comfortable giving. The recipient decides how to redeem the value from the options available to them."
        : "Your indicated budget is " + budgetFormatted + ". You can use it as the gift value or choose a lower amount that feels comfortable. The recipient decides how to redeem it.",
      reason: "This preserves the defining Rewario Gifts experience: the sender gives value and the recipient chooses the redemption.",
    });
    if (input.priority === "flexibility" || input.priority === "not_sure") {
      recommendations.push({
        title: "Keep the redemption choice open",
        detail: "Do not choose airtime, data or a merchant voucher on the recipient's behalf. Let the recipient see the eligible redemption choices when they open the gift.",
        reason: "It keeps the gift useful even when you are unsure what the recipient needs most.",
      });
    }
    if (input.recipientInterests.length) {
      recommendations.push({
        title: "Bring their interests into the personal touch",
        detail: "You mentioned " + input.recipientInterests.join(", ") + ". Use these details to shape your message or card design. The recipient still chooses how to redeem the Rewario Credit.",
        reason: "Their interests can make the gift feel personal without restricting the value to a preselected item.",
      });
    }
    if (input.priority === "personalisation" || input.occasion || input.relationship) {
      recommendations.push({
        title: "Personalise the moment, not the value",
        detail: "Add a short message or select an envelope design if you wish. Both are optional; the gift can be sent without them.",
        reason: "The personal touch can reflect the occasion without limiting how the recipient uses the value.",
      });
    }
    limitations.push("The Concierge does not select a redemption item or guarantee that a particular merchant, voucher, airtime or data option will be available at redemption.");
    limitations.push("A gift draft is not an active gift. Payment verification and the normal activation process are still required.");
    return {
      mode: input.mode,
      headline: "A digital gift that leaves the choice with them",
      summary: input.requestText ? "I have considered your description: “" + input.requestText + "”. For Rewario Gifts, the most suitable starting point is an amount you are comfortable giving. The recipient chooses how to redeem the Rewario Credit." : "For Rewario Gifts, the most suitable starting point is an amount you are comfortable giving. The recipient chooses how to redeem the Rewario Credit.",
      recommendations,
      catalogue: inventory,
      limitations,
      nextStep: "Enter the gift value in the Send Gift form. Add a message or envelope only if you want to.",
      budget: { amountNaira: input.budgetNaira, formatted: budgetFormatted },
      advisoryOnly: true,
    };
  }

  const hasCardDesigns = inventory.publishedPhysicalCardDesigns > 0;
  const hasPrintOptions = inventory.availablePhysicalPrintOptions > 0;
  const hasPackaging = inventory.availablePhysicalPackagingOptions > 0;
  const hasMarketplace = inventory.publishedMarketplaceProducts > 0;

  if (hasCardDesigns && hasPrintOptions) {
    recommendations.push({
      title: "Consider a Rewario physical card",
      detail: "Published card designs and production-ready print options are currently listed. Choose from the options shown in the Surprises form; final cost is calculated after delivery details are confirmed.",
      reason: "A physical card gives the surprise a tangible presentation while keeping the contents personal.",
    });
  } else {
    limitations.push("The physical card catalogue does not currently have both a published design and a production-ready print option. Do not submit an order based on an unavailable option.");
  }

  if (input.recipientInterests.length && hasMarketplace) {
    recommendations.push({
      title: "Browse with their interests in mind",
      detail: "You mentioned " + input.recipientInterests.join(", ") + ". Use these as browsing preferences across the published marketplace. The Concierge has not verified individual product matches, stock or prices.",
      reason: "This makes the search more purposeful without presenting an unverified product as available or orderable.",
    });
  } else if (input.recipientInterests.length && !hasMarketplace) {
    limitations.push("Their interests (" + input.recipientInterests.join(", ") + ") have been noted, but there are no published marketplace products to match against right now.");
  }

  if (hasMarketplace) {
    recommendations.push({
      title: "Explore published marketplace products separately",
      detail: "There are " + inventory.publishedMarketplaceProducts + " published marketplace item(s) in the customer catalogue. The current Surprises order form does not yet let you add these products to a physical-card order; browse them separately and do not assume they can be bundled.",
      reason: "This distinguishes the marketplace catalogue from the currently supported physical-card order flow.",
    });
  } else {
    limitations.push("No published marketplace products are currently listed. The Concierge will not invent an item or substitute an unapproved listing.");
  }

  if (hasPackaging) {
    recommendations.push({
      title: "Confirm packaging in the order quote",
      detail: "There are " + inventory.availablePhysicalPackagingOptions + " active packaging option(s) configured. Packaging cannot currently be selected in this customer form, so Rewario must confirm what is included in the quote.",
      reason: "This avoids implying that a packaging choice is available in the current order form.",
    });
  } else {
    limitations.push("No active customer-selectable packaging option is currently listed.");
  }

  if (input.budgetNaira !== null) {
    limitations.push("Your indicated budget is " + budgetFormatted + ". This is not a quote; printing, packaging, selected products and delivery must be priced by the order quotation service.");
  } else {
    limitations.push("No budget was supplied. Rewario must calculate the complete quote after the destination and selections are known.");
  }
  if (input.location.state || input.location.city) {
    limitations.push("Availability and delivery coverage for " + [input.location.city, input.location.state].filter(Boolean).join(", ") + " must be confirmed by the fulfilment and quotation process.");
  }
  if (recommendations.length === 0) {
    recommendations.push({
      title: "Wait for confirmed catalogue options",
      detail: "The Concierge cannot recommend a physical item or card format until approved designs, print options or products are available.",
      reason: "This avoids presenting an unavailable option as orderable.",
    });
  }
  return {
    mode: input.mode,
    headline: "Plan a physical surprise with confirmed options",
    summary: input.requestText ? "I have considered your description: “" + input.requestText + "”. Rewario Surprises is a separate physical delivery service. Product choice, card production, packaging and delivery are confirmed independently of digital Rewario Credit." : "Rewario Surprises is a separate physical delivery service. Product choice, card production, packaging and delivery are confirmed independently of digital Rewario Credit.",
    recommendations,
    catalogue: inventory,
    limitations,
    nextStep: hasCardDesigns && hasPrintOptions
      ? "Review the published card and print options in Rewario Surprises, then request the full quote before payment. Marketplace add-ons are not yet selectable in this order flow."
      : "Review the Surprises page for future catalogue updates. Do not pay for an unlisted or unconfirmed item.",
    budget: { amountNaira: input.budgetNaira, formatted: budgetFormatted },
    advisoryOnly: true,
  };
}
