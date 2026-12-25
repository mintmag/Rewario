import { getSupabaseClient } from "/js/supabase.js";
import { getVerifiedUser, signOut } from "/js/auth.js";
import { watchForSignOut } from "/js/session-guard.js";
import { listMySurpriseOrders, getSurpriseDeliveryTracking } from "/js/services/delivery.service.js";
import { getPublicErrorMessage } from "/js/error-handler.js";

const select = document.querySelector("#tracking-order");
const status = document.querySelector("#tracking-status");
const result = document.querySelector("#tracking-result");
const refresh = document.querySelector("#tracking-refresh");
const logout = document.querySelector("#sign-out");
let stopWatching;

const statusLabels = {
  draft: "Order received",
  payment_pending: "Awaiting payment",
  paid: "Payment confirmed",
  stock_confirmed: "Preparing your order",
  procurement_required: "Preparing your order",
  procurement: "Preparing your order",
  card_design_approved: "Card design confirmed",
  printing: "Your card is being printed",
  packaging: "Your card is being prepared",
  ready_for_dispatch: "Ready for dispatch",
  dispatched: "On its way",
  collected: "Collected by delivery partner",
  in_transit: "On its way",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  delivery_failed: "Delivery needs attention",
  returned: "Returned",
  cancelled: "Cancelled",
};
function el(tag, className, text) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text !== undefined && text !== null) item.textContent = String(text);
  return item;
}
function dateLabel(value) {
  if (!value) return "Not yet scheduled";
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat("en-NG", { dateStyle: "medium", timeStyle: "short" }).format(date)
    : "Date to be confirmed";
}
function announce(message, kind = "info") {
  status.textContent = message;
  status.dataset.kind = kind;
  status.hidden = !message;
}
function renderTracking(data) {
  result.replaceChildren();
  const overview = el("section", "tracking-order-card");
  overview.append(el("p", "tracking-kicker", "ORDER " + data.order.reference));
  overview.append(el("h2", "", statusLabels[data.order.status] || "Order update"));
  overview.append(el("p", "tracking-meta", "Placed " + dateLabel(data.order.createdAt)));
  if (data.fulfilment) {
    overview.append(el("p", "tracking-detail", "Delivery progress: " + (statusLabels[data.fulfilment.status] || data.fulfilment.status.replaceAll("_", " "))));
    if (data.fulfilment.scheduledDeliveryAt) overview.append(el("p", "tracking-meta", "Planned delivery: " + dateLabel(data.fulfilment.scheduledDeliveryAt)));
    if (data.fulfilment.dispatchedAt) overview.append(el("p", "tracking-meta", "Dispatched: " + dateLabel(data.fulfilment.dispatchedAt)));
  } else {
    overview.append(el("p", "tracking-detail", "Your order is being prepared. Delivery details will appear here when they are ready."));
  }
  result.append(overview);

  if (data.parcels.length) {
    const parcelSection = el("section", "tracking-section");
    parcelSection.append(el("h2", "", "Delivery details"));
    for (const parcel of data.parcels) {
      const card = el("article", "tracking-parcel");
      card.append(el("strong", "", parcel.reference));
      card.append(el("p", "", statusLabels[parcel.status] || parcel.status.replaceAll("_", " ")));
      if (parcel.carrier) card.append(el("p", "tracking-meta", "Delivery partner: " + parcel.carrier + (parcel.service ? " · " + parcel.service : "")));
      if (parcel.carrierReference) card.append(el("p", "tracking-meta", "Tracking reference: " + parcel.carrierReference));
      if (parcel.estimatedDeliveryAt) card.append(el("p", "tracking-meta", "Estimated delivery: " + dateLabel(parcel.estimatedDeliveryAt)));
      if (parcel.trackingUrl) {
        const link = el("a", "tracking-external", "View carrier updates");
        link.href = parcel.trackingUrl;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        card.append(link);
      }
      parcelSection.append(card);
    }
    result.append(parcelSection);
  }

  const timeline = el("section", "tracking-section");
  timeline.append(el("h2", "", "Delivery timeline"));
  if (!data.events.length) {
    timeline.append(el("p", "tracking-empty", "There are no delivery updates yet. We will add them here as your order progresses."));
  } else {
    const list = el("ol", "tracking-timeline");
    for (const event of data.events) {
      const item = el("li", "tracking-event");
      item.append(el("span", "tracking-event-dot"));
      item.append(el("strong", "", event.description || statusLabels[event.status] || event.status.replaceAll("_", " ")));
      if (event.location) item.append(el("span", "tracking-meta", event.location));
      item.append(el("time", "tracking-meta", dateLabel(event.occurredAt)));
      list.append(item);
    }
    timeline.append(list);
  }
  result.append(timeline);
}
async function loadOrders(selectedReference = "") {
  refresh.disabled = true;
  try {
    const orders = await listMySurpriseOrders({ limit: 50, offset: 0 });
    select.replaceChildren();
    if (!orders.length) {
      select.append(new Option("No physical card orders yet", ""));
      result.replaceChildren(el("p", "tracking-empty", "When you place a physical card order, you can follow its progress here."));
      return;
    }
    select.append(new Option("Choose an order", ""));
    for (const order of orders) {
      const option = new Option(order.reference + " · " + (statusLabels[order.status] || order.status.replaceAll("_", " ")), order.reference);
      select.append(option);
    }
    const chosen = orders.find(order => order.reference === selectedReference) || orders[0];
    select.value = chosen.reference;
    await loadSelectedOrder();
  } catch (error) {
    announce(getPublicErrorMessage(error, "Your orders could not be loaded. Please try again."), "error");
    select.replaceChildren(new Option("Orders unavailable", ""));
  } finally {
    refresh.disabled = false;
  }
}
async function loadSelectedOrder() {
  const reference = select.value;
  if (!reference) return;
  refresh.disabled = true;
  result.replaceChildren(el("p", "tracking-empty", "Loading delivery updates…"));
  try {
    const data = await getSurpriseDeliveryTracking(reference);
    announce("");
    renderTracking(data);
  } catch (error) {
    result.replaceChildren(el("p", "tracking-empty", getPublicErrorMessage(error, "Delivery updates could not be loaded.")));
  } finally {
    refresh.disabled = false;
  }
}
try {
  const supabase = getSupabaseClient();
  const user = await getVerifiedUser();
  if (!user) globalThis.location.replace("/auth/login.html");
  else {
    stopWatching = watchForSignOut(supabase, () => {
      stopWatching?.();
      globalThis.location.replace("/auth/login.html");
    });
    await loadOrders();
  }
} catch (error) {
  announce(getPublicErrorMessage(error, "Please sign in to view your delivery updates."), "error");
}
select.addEventListener("change", () => void loadSelectedOrder());
refresh.addEventListener("click", () => void loadOrders(select.value));
logout.addEventListener("click", async () => {
  logout.disabled = true;
  try {
    const { error } = await signOut();
    if (error) throw error;
    globalThis.location.replace("/auth/login.html");
  } catch {
    announce("You could not be signed out. Please try again.", "error");
    logout.disabled = false;
  }
});
