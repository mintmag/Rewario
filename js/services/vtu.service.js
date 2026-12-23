import { getSupabaseClient } from "../supabase.js";

const NETWORKS = new Set(["mtn", "airtel", "glo", "9mobile"]);

function safeError(error) {
  let message = "The data bundle catalogue is temporarily unavailable.";
  if (typeof error?.message === "string" && error.message.length < 240) message = error.message;
  if (error?.context instanceof Response) {
    return error.context.clone().json().then(payload =>
      typeof payload?.message === "string" && payload.message.length < 240
        ? payload.message
        : message
    ).catch(() => message);
  }
  return Promise.resolve(message);
}

export async function listVtuDataBundles(network) {
  const selected = String(network ?? "").trim().toLowerCase();
  if (!NETWORKS.has(selected)) throw new TypeError("Choose a supported mobile network.");
  const { data, error } = await getSupabaseClient().functions.invoke(
    "vtu-data-bundles?network=" + encodeURIComponent(selected),
    { method: "GET" }
  );
  if (error) {
    const message = await safeError(error);
    const failure = new Error(message);
    failure.code = "VTU_CATALOGUE_UNAVAILABLE";
    throw failure;
  }
  if (!data || data.success !== true || data.data?.network !== selected || !Array.isArray(data.data?.bundles)) {
    throw new Error("The data bundle catalogue returned an invalid response.");
  }
  const bundles = data.data.bundles.map(item => {
    const code = String(item?.code ?? "");
    const name = String(item?.name ?? "");
    const amountMinor = Number(item?.amount_minor);
    if (!/^[A-Za-z0-9_-]{2,60}$/.test(code) || !name || name.length > 120 ||
        !Number.isSafeInteger(amountMinor) || amountMinor <= 0 || item?.currency !== "NGN") {
      throw new Error("The provider returned an invalid data bundle.");
    }
    return Object.freeze({ code, name, amountMinor, currency: "NGN" });
  });
  return Object.freeze({ network: selected, bundles: Object.freeze(bundles) });
}
