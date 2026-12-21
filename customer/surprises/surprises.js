import { getVerifiedUser } from "/js/auth.js";
import { listPhysicalCardCatalogue, createPhysicalCardOrderDraft, newSurpriseOrderIdempotencyKey } from "/js/services/surprise.service.js";
import { bindMessageStudio } from "/js/message-studio.js";

const form = document.querySelector("#surprise-order-form");
const designsRoot = document.querySelector("#surprise-designs");
const status = document.querySelector("#surprise-form-status");
const submit = document.querySelector("#surprise-submit");
const result = document.querySelector("#surprise-order-result");
const contactSelect = document.querySelector("#surprise-contact-preference");
const consentWrap = document.querySelector("#surprise-contact-consent-wrap");
let catalogue = null;

bindMessageStudio({
  messageInput: document.querySelector("#surprise-card-message"),
  occasion: document.querySelector("#surprise-message-occasion"),
  tone: document.querySelector("#surprise-message-tone"),
  relationship: document.querySelector("#surprise-message-relationship"),
  length: document.querySelector("#surprise-message-length"),
  notes: document.querySelector("#surprise-message-notes"),
  status: document.querySelector("#surprise-message-status"),
  generate: document.querySelector("#surprise-message-generate"),
  refine: document.querySelector("#surprise-message-refine")
});

function announce(message, error = false) {
  status.textContent = message;
  status.dataset.kind = error ? "error" : "info";
}
function renderDesigns(data) {
  if (!data.designs.length) {
    designsRoot.textContent = "No physical card designs are currently published. You can review this service, but cannot submit an order until a design is available.";
    submit.disabled = true;
    return;
  }
  designsRoot.replaceChildren();
  const addOption = (id, titleText, detailText, selected = false) => {
    const label = document.createElement("label");
    label.className = "surprise-design-option";
    const radio = document.createElement("input");
    radio.type = "radio"; radio.name = "cardDesignId"; radio.value = id; radio.checked = selected;
    const details = document.createElement("span");
    const title = document.createElement("strong"); title.textContent = titleText;
    const description = document.createElement("small"); description.textContent = detailText;
    details.append(title, description); label.append(radio, details); designsRoot.append(label);
  };
  addOption("", "Let Rewario recommend a design", "Our team will confirm the available design before production.", true);
  data.designs.forEach(design => addOption(design.id, design.name, design.description || design.category?.name || "Rewario physical card design"));
}
function buildPayload() {
  const data = new FormData(form);
  const contactPreference = String(data.get("recipientContactPreference") || "no_advance_call");
  const authorised = data.get("recipientContactAuthorised") === "on";
  if (contactPreference !== "no_advance_call" && !authorised) throw new Error("Please confirm the recipient has authorised a pre-delivery call, or choose no advance call.");
  const payload = {
    recipientName: String(data.get("recipientName") || "").trim(),
    recipientPhone: String(data.get("recipientPhone") || "").trim(),
    deliveryState: String(data.get("deliveryState") || "").trim(),
    deliveryCity: String(data.get("deliveryCity") || "").trim(),
    deliveryAddress: String(data.get("deliveryAddress") || "").trim(),
    cardMessage: String(data.get("cardMessage") || "").trim(),
    recipientContactPreference: contactPreference,
    recipientContactAuthorised: authorised,
    preserveSurprise: data.get("preserveSurprise") === "on",
    revealSenderIdentity: data.get("revealSenderIdentity") === "on",
  };
  const keys = {recipientEmail:"recipientEmail",recipientWhatsapp:"recipientWhatsapp",deliveryArea:"deliveryArea",deliveryLandmark:"deliveryLandmark",deliveryInstructions:"deliveryInstructions",preferredDeliveryDate:"preferredDeliveryDate",cardSenderDisplayName:"cardSenderDisplayName",cardRecipientDisplayName:"cardRecipientDisplayName"};
  for (const [field, target] of Object.entries(keys)) {
    const value = String(data.get(field) || "").trim();
    if (value) payload[target] = value;
  }
  const design = form.querySelector('input[name="cardDesignId"]:checked')?.value;
  if (design) payload.cardDesignId = design;
  if (payload.cardDesignId && !catalogue?.designs?.some(item => item.id === payload.cardDesignId)) throw new Error("Please select a currently published card design.");
  return payload;
}
contactSelect.addEventListener("change", () => { consentWrap.hidden = contactSelect.value === "no_advance_call"; });
form.addEventListener("submit", async event => {
  event.preventDefault(); submit.disabled = true; result.hidden = true; announce("Preparing your secure order draft…");
  try {
    const user = await getVerifiedUser();
    if (!user) throw new Error("Please sign in to prepare a Rewario Surprises order.");
    const order = await createPhysicalCardOrderDraft(buildPayload(), newSurpriseOrderIdempotencyKey());
    result.hidden = false; result.replaceChildren();
    const heading = document.createElement("strong"); heading.textContent = "Your order draft has been created";
    const reference = document.createElement("p"); reference.textContent = "Reference: " + String(order.order_reference || "Pending reference");
    const explanation = document.createElement("p"); explanation.textContent = "This is an unpaid draft. Rewario must confirm the design, print specification, packaging, production availability, full price and delivery charge before payment can be requested.";
    result.append(heading, reference, explanation);
    announce("Order draft prepared. No payment has been collected.");
  } catch (error) {
    announce(error instanceof Error ? error.message : "The order draft could not be prepared.", true);
  } finally { submit.disabled = false; }
});
(async function initialise() {
  try { catalogue = await listPhysicalCardCatalogue(); renderDesigns(catalogue); if (catalogue.designs.length) submit.disabled = false; }
  catch (error) { designsRoot.textContent = error instanceof Error ? error.message : "The physical card collection is not available yet."; submit.disabled = true; }
})();
