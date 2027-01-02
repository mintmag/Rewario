import { chromium } from "playwright";
import assert from "node:assert/strict";

const browser = await chromium.launch({ headless: true });
try {
  for (const viewport of [{ name: "mobile", width: 390, height: 844 }, { name: "small-mobile", width: 360, height: 780 }, { name: "desktop", width: 1365, height: 900 }]) {
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
    const page = await context.newPage();
    await page.goto("http://127.0.0.1:4173/customer/gifts/create.html", { waitUntil: "domcontentloaded" });
    const composer = await page.evaluate(() => {
      const checks = [...document.querySelectorAll(".consent-row input[type=checkbox]")].map(input => {
        const box = input.getBoundingClientRect();
        const row = input.closest(".consent-row").getBoundingClientRect();
        const text = input.closest(".consent-row").querySelector("span").getBoundingClientRect();
        return { width: box.width, height: box.height, textInside: text.right <= row.right + 1, textLeft: text.left, rowRight: row.right };
      });
      const envelope = document.querySelector(".gift-envelope-brand-promise__art").getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        checks,
        envelopeWidth: envelope.width,
        corporateVisible: !!document.querySelector(".corporate-gifting-direction a[href='/customer/corporate/']"),
        studioLinks: [...document.querySelectorAll("a[href='/customer/card-studio/']")].map(a => a.target)
      };
    });
    assert.equal(composer.overflow, false, viewport.name + ": no horizontal overflow");
    assert.equal(composer.corporateVisible, true, viewport.name + ": corporate gifting route is visible");
    assert.ok(composer.checks.length >= 2, "Consent controls should be present");
    for (const check of composer.checks) {
      assert.ok(check.width >= 16 && check.width <= 20, viewport.name + ": checkbox width stays compact");
      assert.ok(check.height >= 16 && check.height <= 20, viewport.name + ": checkbox height stays compact");
      assert.equal(check.textInside, true, viewport.name + ": consent copy stays inside its row");
    }
    assert.ok(composer.studioLinks.every(target => target !== "_blank"), "Card Studio must stay in the current tab");
    await page.screenshot({ path: `artifacts/customer-journey/${viewport.name}-create-gift.png`, fullPage: true });
    await page.goto("http://127.0.0.1:4173/recipient/reveal.html", { waitUntil: "domcontentloaded" });
    const reveal = await page.evaluate(() => {
      const art = document.querySelector(".reveal-envelope-art").getBoundingClientRect();
      return { overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth, artWidth: art.width, viewport: document.documentElement.clientWidth };
    });
    assert.equal(reveal.overflow, false, viewport.name + ": recipient page has no horizontal overflow");
    assert.ok(reveal.artWidth <= (viewport.width <= 620 ? 175 : 230) + 1, viewport.name + ": recipient envelope stays within its size limit");
    await page.screenshot({ path: `artifacts/customer-journey/${viewport.name}-recipient-reveal.png`, fullPage: true });
    await page.goto("http://127.0.0.1:4173/customer/dashboard.html", { waitUntil: "domcontentloaded" });
    assert.ok(await page.locator(".dashboard-account-shortcuts a[href='/customer/account/profile.html']").isVisible(), "Profile shortcut must be visible on the dashboard");
    await context.close();
  }
  console.log("Customer mobile journey visual checks passed at 390px, 360px and desktop.");
} finally {
  await browser.close();
}
