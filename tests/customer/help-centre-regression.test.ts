Deno.test("customer Help Centre separates FAQ content from topic-filter controls", async () => {
  const script = await Deno.readTextFile(new URL("../../customer/support/help.js", import.meta.url));
  if (!script.includes("const faqTopics=[")) throw new Error("FAQ content collection is missing.");
  if (!script.includes('topicFilters=document.getElementById("help-topics")')) throw new Error("Topic filter control binding is missing.");
  if (!script.includes("faqTopics.filter(")) throw new Error("Search must filter the FAQ content collection.");
  if (!script.includes("topicFilters.addEventListener(")) throw new Error("Topic filter interaction is missing.");
  if (script.includes("const rows=topics.filter(")) throw new Error("The previous duplicate topics binding must not return.");
});
