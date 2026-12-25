function assertIncludes(source, value, label) {
  if (!source.includes(value)) throw new Error(label + ": expected " + value);
}

Deno.test("digital gift creation page closes its markup cleanly", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/gifts/create.html", import.meta.url));
  assertIncludes(html, 'type="module" src="/js/gift-create.js"', "gift creation entry point");
  assertIncludes(html, "</script>\n</body>", "real line break before body close");
  if (html.includes("</script>\\n</body>")) {
    throw new Error("The page must not contain a literal escaped newline before the body close.");
  }
  assertIncludes(html, "</html>\n", "complete document close");
});

Deno.test("digital gift page explains the current next step clearly", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/gifts/create.html", import.meta.url));
  assertIncludes(html, "Save my gift details", "draft action");
  assertIncludes(html, "Your gift has not been paid for or sent yet.", "draft state explanation");
  assertIncludes(html, "gift-flow-steps", "ordered gift creation journey");
  assertIncludes(html, "field-requirement is-required", "explicit required-field indicator");
  assertIncludes(html, "field-requirement is-optional", "explicit optional-field indicator");
  assertIncludes(html, "Make the moment memorable.", "luxury composer introduction");
  assertIncludes(html, "REWARIO MESSAGE STUDIO", "AI message assistance");
  assertIncludes(html, "no money will be collected", "payment status explanation");
});
