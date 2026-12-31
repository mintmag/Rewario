import { getSupabaseClient } from "../../js/supabase.js";
import { signOut } from "../../js/auth.js";

const $ = (selector) => document.querySelector(selector);
const statusBox = $("#admin-status");
const identity = $("#admin-identity");
const signOutButton = $("#admin-sign-out");
const accessPanel = $("#admin-access-panel");
const workspace = $("#catalogue-workspace");
const countLabel = $("#catalogue-count");
const summary = $("#catalogue-summary");
const refreshButton = $("#catalogue-refresh");
const seedButton = $("#catalogue-seed");
let supabase;
let busy = false;

function announce(message, error = false) {
  statusBox.textContent = message;
  statusBox.dataset.kind = error ? "error" : "info";
  statusBox.hidden = !message;
}

async function readCatalogue() {
  refreshButton.disabled = true;
  try {
    const { data, error } = await supabase.functions.invoke("list-digital-card-catalogue", { method: "GET" });
    if (error || data?.success !== true || !Array.isArray(data?.data?.designs)) {
      throw new Error(data?.message || "The digital card catalogue could not be checked.");
    }
    const count = data.data.design_count;
    countLabel.textContent = Number(count).toLocaleString("en-NG") + " published digital designs";
    summary.textContent = count === 320
      ? "The complete 320-design collection is published and visible to customers."
      : "The published catalogue currently contains " + count + " of the 320 intended designs. Initialise missing designs to complete the collection.";
    seedButton.disabled = count >= 320;
    seedButton.textContent = count >= 320 ? "All 320 designs are present" : "Initialise missing designs";
    announce("Catalogue status refreshed.");
  } catch (error) {
    announce(error instanceof Error ? error.message : "The catalogue could not be checked.", true);
  } finally {
    refreshButton.disabled = false;
  }
}

async function initialiseCatalogue() {
  if (busy) return;
  busy = true;
  seedButton.disabled = true;
  refreshButton.disabled = true;
  announce("Initialising and verifying the digital card collection…");
  try {
    const { data, error } = await supabase.functions.invoke("admin-seed-digital-card-catalogue", {
      method: "POST",
      body: {},
    });
    if (error || data?.success !== true || data?.data?.verified_total !== 320) {
      throw new Error(data?.message || "The 320-design collection could not be verified.");
    }
    announce("The 320-design Rewario digital card collection has been initialised and verified.");
    await readCatalogue();
  } catch (error) {
    announce(error instanceof Error ? error.message : "The catalogue could not be initialised.", true);
  } finally {
    busy = false;
    refreshButton.disabled = false;
    if (seedButton.textContent !== "All 320 designs are present") seedButton.disabled = false;
  }
}

async function start() {
  try {
    supabase = getSupabaseClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data?.user) {
      identity.textContent = "Not signed in";
      $("#admin-access-message").textContent = "Sign in with the global Super Admin account to initialise the catalogue.";
      $("#admin-login-link").hidden = false;
      return;
    }
    identity.textContent = data.user.email || "Authenticated administrator";
    signOutButton.hidden = false;
    accessPanel.hidden = true;
    workspace.hidden = false;
    await readCatalogue();
  } catch (error) {
    announce(error instanceof Error ? error.message : "The administration page could not start.", true);
  }
}

refreshButton.addEventListener("click", readCatalogue);
seedButton.addEventListener("click", initialiseCatalogue);
signOutButton.addEventListener("click", async () => {
  signOutButton.disabled = true;
  try { await signOut(); globalThis.location.assign("/auth/login.html"); }
  catch { announce("Sign out could not be confirmed. Close this tab after ending your session.", true); signOutButton.disabled = false; }
});
start();
