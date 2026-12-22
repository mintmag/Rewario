function assertIncludes(source, value, label) {
  if (!source.includes(value)) throw new Error(label + ": expected " + value);
}

for (const page of ["wallet.html", "rewards.html"]) {
  Deno.test("customer " + page + " stays private and registers the PWA", async () => {
    const html = await Deno.readTextFile(new URL("../../customer/account/" + page, import.meta.url));
    assertIncludes(html, '<meta name="robots" content="noindex,nofollow,noarchive">', "private account indexing policy");
    assertIncludes(html, '<script type="module" src="/js/pwa.js"></script>', "PWA registration");
    assertIncludes(html, "customer/account/" + (page === "wallet.html" ? "wallet.js" : "rewards.js"), "page controller");
  });
}
