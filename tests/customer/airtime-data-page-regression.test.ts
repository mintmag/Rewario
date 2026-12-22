function assertIncludes(source, value, label) {
  if (!source.includes(value)) throw new Error(label + ": expected " + value);
}

Deno.test("airtime and data page remains private and supports PWA installation", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/value-services/index.html", import.meta.url));
  assertIncludes(html, '<meta name="robots" content="noindex,nofollow,noarchive">', "private page indexing policy");
  assertIncludes(html, '<link rel="manifest" href="/manifest.json">', "web app manifest");
  assertIncludes(html, '<script type="module" src="/js/pwa.js"></script>', "PWA registration");
});

Deno.test("unavailable airtime and data controls cannot submit provider requests", async () => {
  const script = await Deno.readTextFile(new URL("../../customer/value-services/value-services.js", import.meta.url));
  assertIncludes(script, 'form?.querySelectorAll("input, select, button")', "disabled purchase controls");
  assertIncludes(script, 'tab.disabled = true', "disabled service tabs");
  if (script.includes("requestAirtimeTopup") || script.includes("requestDataBundle")) {
    throw new Error("Unavailable services must not invoke provider adapters.");
  }
});
