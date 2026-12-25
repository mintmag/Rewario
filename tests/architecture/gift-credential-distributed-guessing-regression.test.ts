Deno.test("public gift reveal and redemption credential checks resist distributed guessing", async () => {
  const paths = [
    "../../supabase/functions/reveal-gift/index.ts",
    "../../supabase/functions/authorize-gift-redemption/index.ts",
  ];
  for (const relative of paths) {
    const source = await Deno.readTextFile(new URL(relative, import.meta.url));
    for (const fragment of [
      "getRequestIpIdentifier",
      "requireRateLimit",
      "createSupabaseRateLimitStore",
      "REFERENCE_RATE_LIMIT",
      "GLOBAL_GIFT_RATE_LIMIT",
      'identifier: "gift-reference:" + input.giftReference',
      "constantTimeEqualHex",
      "hashGiftCredential",
      "recordFailedAttempt",
    ]) {
      if (!source.includes(fragment)) {
        throw new Error(`${relative} is missing credential-abuse safeguard: ${fragment}`);
      }
    }
    if (!source.includes("limit: 20, windowSeconds: 900")) {
      throw new Error(`${relative} must cap distributed guesses to 20 per gift in 15 minutes.`);
    }
    if (!source.includes("limit: 5, windowSeconds: 900")) {
      throw new Error(`${relative} must retain the per-IP, per-gift attempt cap.`);
    }
    if (source.includes("console.log(input.") || source.includes("console.error(input.")) {
      throw new Error(`${relative} must never log submitted recipient credentials.`);
    }
  }
});
