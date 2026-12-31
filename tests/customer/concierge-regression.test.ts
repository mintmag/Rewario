function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

Deno.test("Digital Send Gift page includes a distinct open-choice Concierge", async () => {
  const html = await Deno.readTextFile("customer/gifts/create.html");
  const script = await Deno.readTextFile("js/concierge.js");
  assert(html.includes('data-concierge-mode="digital_gift"'), "Digital Concierge mode must be explicit.");
  assert(html.includes('id="gift-concierge-title"'), "Digital Concierge heading is missing.");
  assert(html.includes('href="/css/concierge.css"'), "Concierge styling is missing from the Send Gift page.");
  assert(html.includes('src="/js/concierge.js"'), "Concierge controller is missing from the Send Gift page.");
  assert(script.includes('mode,') && script.includes('getConciergeAdvice'), "Concierge controller must submit the selected mode to the service.");
  assert(script.includes("textContent"), "Concierge output must be rendered as text, not trusted HTML.");
});

Deno.test("Physical Surprises page has a separate Concierge and optional budget", async () => {
  const html = await Deno.readTextFile("customer/surprises/index.html");
  assert(html.includes('data-concierge-mode="physical_surprise"'), "Physical Concierge mode must be explicit.");
  assert(html.includes('id="surprise-concierge-budget"'), "Physical Concierge should accept an optional budget.");
  assert(html.includes("published card, print, packaging and marketplace options"), "Physical Concierge must explain that advice depends on actual catalogue data.");
  assert(html.includes('src="/js/concierge.js"'), "Concierge controller is missing from the Surprises page.");
});

Deno.test("Concierge browser service invokes the authenticated server endpoint", async () => {
  const service = await Deno.readTextFile("js/services/concierge.service.js");
  const script = await Deno.readTextFile("js/concierge.js");
  assert(service.includes('invokeAuthenticatedFunction("rewario-concierge"'), "Concierge must use the authenticated Edge Function.");
  assert(!service.includes("fetch("), "Concierge must not bypass the shared authenticated Edge Function client.");
  assert(script.includes("output.replaceChildren()"), "Results must replace old content safely.");
  assert(!script.includes("innerHTML"), "Untrusted Concierge response must never be injected as HTML.");
});
