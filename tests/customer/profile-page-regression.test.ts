function assertIncludes(source, value, label) {
  if (!source.includes(value)) throw new Error(label + ": expected " + value);
}

Deno.test("customer profile page is excluded from indexing and registers the PWA", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/account/profile.html", import.meta.url));
  assertIncludes(html, '<meta name="robots" content="noindex,nofollow,noarchive">', "private account indexing policy");
  assertIncludes(html, '<script type="module" src="/js/pwa.js"></script>', "PWA registration");
  assertIncludes(html, 'src="/js/profile-ui.js"', "profile controller");
});

Deno.test("profile form keeps passkey setup and editable account details available", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/account/profile.html", import.meta.url));
  assertIncludes(html, 'data-passkey-register', "passkey control");
  assertIncludes(html, 'data-profile-form', "profile form");
  assertIncludes(html, 'name="time_zone"', "regional time-zone preference");
});
