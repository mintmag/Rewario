import { assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";

Deno.test("digital gift creation page closes its markup cleanly", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/gifts/create.html", import.meta.url));
  assertStringIncludes(html, 'type="module" src="/js/gift-create.js"');
  assertStringIncludes(html, "</script>\n</body>");
  if (html.includes("</script>\\n</body>")) {
    throw new Error("The page must not contain a literal escaped newline before the body close.");
  }
  assertEquals(html.endsWith("</html>\n"), true);
});

Deno.test("digital gift page explains the current next step clearly", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/gifts/create.html", import.meta.url));
  assertStringIncludes(html, "Save gift draft");
  assertStringIncludes(html, "Your gift has not been paid for or sent yet.");
  assertStringIncludes(html, "no money will be collected");
});
