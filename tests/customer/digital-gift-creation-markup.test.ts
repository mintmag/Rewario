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


Deno.test("digital gift composer presents AI assistance before the required message field", async () => {
  const html = await Deno.readTextFile(new URL("../../customer/gifts/create.html", import.meta.url));
  if (html.indexOf('id="message-studio-title"') > html.indexOf('id="sender_message"')) {
    throw new Error("AI Message Studio must appear before the required message field.");
  }
  const order = [
    'id="amount"',
    'id="message-studio-title"',
    'id="sender_message"',
    'id="gift-envelope-title"',
    'id="gift-media-title"',
    'id="gift-portrait-title"',
    'Recipient details',
    'How your name appears',
    'Delivery timing',
  ].map((marker) => html.indexOf(marker));
  if (order.some((position) => position < 0) || order.some((position, index) => index > 0 && position <= order[index - 1])) {
    throw new Error("Gift creation sections must follow the sender's natural composition sequence.");
  }
});

Deno.test("optional photo consent is only required when a photo is attached", async () => {
  const page = await Deno.readTextFile(new URL("../../js/gift-create.js", import.meta.url));
  assertIncludes(page, "recipientPortrait.hasPhoto() && !recipientPortrait.hasPermission()", "conditional portrait consent");
});
