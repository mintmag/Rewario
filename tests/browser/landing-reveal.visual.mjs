import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";

const browser = await chromium.launch({ headless: true });
const failures = [];
try {
  await mkdir("artifacts/landing-reveal", { recursive: true });
  for (const viewport of [
    { name: "desktop", width: 1365, height: 900 },
    { name: "mobile", width: 390, height: 844 },
  ]) {
    const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
    const page = await context.newPage();
    await page.goto("http://127.0.0.1:4173/", { waitUntil: "networkidle" });
    await page.evaluate(() => {
      for (const selector of [".landing-envelope__flap", ".landing-envelope__seal", ".landing-envelope__card", ".landing-card-cover"]) {
        const element = document.querySelector(selector);
        if (!element) throw new Error("Missing animation layer: " + selector);
        element.style.animationDuration = "4s";
        element.style.animationDelay = "0s";
        // Reset the active CSS timeline after shortening the duration so the
        // 38% and 55% checkpoints are deterministic on slower CI runners.
        for (const animation of element.getAnimations()) {
          animation.currentTime = 0;
          animation.play();
        }
      }
    });

    // The closed state must contain only the envelope. The card remains behind
    // the envelope body until the flap has begun opening.
    await page.waitForTimeout(100);
    const closed = await page.evaluate(() => ({
      cardZ: getComputedStyle(document.querySelector(".landing-envelope__card")).zIndex,
      backZ: getComputedStyle(document.querySelector(".landing-envelope__back")).zIndex,
      flapZ: getComputedStyle(document.querySelector(".landing-envelope__flap")).zIndex,
    }));
    assert.equal(closed.cardZ, "0", `${viewport.name}: closed card must remain behind the envelope`);
    assert.equal(closed.backZ, "1", `${viewport.name}: envelope body must conceal the card`);
    assert.equal(closed.flapZ, "6", `${viewport.name}: closed flap must be the top envelope layer`);
    await page.screenshot({ path: `artifacts/landing-reveal/${viewport.name}-closed-envelope.png`, fullPage: true });

    // At 38% the envelope is open, the seal is released, and the card must
    // have physically cleared the envelope before its own cover starts opening.
    await page.waitForTimeout(1550);
    const emergence = await page.evaluate(() => {
      const envelope = document.querySelector(".landing-envelope").getBoundingClientRect();
      const card = document.querySelector(".landing-envelope__card");
      const cardRect = card.getBoundingClientRect();
      const flap = getComputedStyle(document.querySelector(".landing-envelope__flap"));
      const seal = getComputedStyle(document.querySelector(".landing-envelope__seal"));
      const cover = getComputedStyle(document.querySelector(".landing-card-cover"));
      return {
        gap: envelope.top - cardRect.bottom,
        cardZ: getComputedStyle(card).zIndex,
        flapTransform: flap.transform,
        sealOpacity: Number(seal.opacity),
        coverMatrix: new DOMMatrixReadOnly(cover.transform).m11,
        horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    });
    assert.ok(emergence.gap > 12, `${viewport.name}: card must visibly clear envelope by >12px; got ${emergence.gap}`);
    assert.equal(emergence.cardZ, "7", `${viewport.name}: raised card must sit above flap and pocket`);
    assert.notEqual(emergence.flapTransform, "none", `${viewport.name}: flap must animate open`);
    assert.ok(emergence.sealOpacity < 0.2, `${viewport.name}: seal must release before card rise`);
    assert.ok(emergence.coverMatrix > 0.7, `${viewport.name}: card cover should still be closed during emergence`);
    assert.equal(emergence.horizontalOverflow, false, `${viewport.name}: no horizontal overflow`);
    await page.screenshot({ path: `artifacts/landing-reveal/${viewport.name}-card-emerged.png`, fullPage: true });

    // At 55% the card cover must rotate away and reveal the separate interior.
    await page.waitForTimeout(680);
    const opening = await page.evaluate(() => {
      const matrix = new DOMMatrixReadOnly(getComputedStyle(document.querySelector(".landing-card-cover")).transform);
      const inside = document.querySelector(".landing-card-inside").getBoundingClientRect();
      const cover = document.querySelector(".landing-card-cover").getBoundingClientRect();
      return { rotationCosine: matrix.m11, insideVisible: inside.width > 0 && inside.height > 0, coverWidth: cover.width };
    });
    assert.ok(opening.rotationCosine < -0.5, `${viewport.name}: card cover must rotate open`);
    assert.equal(opening.insideVisible, true, `${viewport.name}: inner message panel must remain rendered`);
    await page.screenshot({ path: `artifacts/landing-reveal/${viewport.name}-card-open.png`, fullPage: true });
    await context.close();
  }

  // Respect the device's reduced-motion preference without hiding the gift.
  const reduced = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
  const reducedPage = await reduced.newPage();
  await reducedPage.goto("http://127.0.0.1:4173/", { waitUntil: "networkidle" });
  const reducedState = await reducedPage.evaluate(() => {
    const envelope = document.querySelector(".landing-envelope").getBoundingClientRect();
    const card = document.querySelector(".landing-envelope__card").getBoundingClientRect();
    return {
      animation: getComputedStyle(document.querySelector(".landing-envelope__card")).animationName,
      cardZ: getComputedStyle(document.querySelector(".landing-envelope__card")).zIndex,
      backZ: getComputedStyle(document.querySelector(".landing-envelope__back")).zIndex,
      gap: envelope.top - card.bottom,
      coverTransform: getComputedStyle(document.querySelector(".landing-card-cover")).transform,
    };
  });
  assert.equal(reducedState.animation, "none", "reduced-motion users should not receive looping animation");
  assert.equal(reducedState.cardZ, "0", "reduced-motion users should see a closed envelope with card concealed");
  assert.equal(reducedState.backZ, "1", "envelope body must cover the card for reduced-motion users");
  assert.equal(reducedState.coverTransform, "none", "reduced-motion users should see the closed envelope, not a revealed card");
  await reducedPage.screenshot({ path: "artifacts/landing-reveal/mobile-reduced-motion.png", fullPage: true });
  await reduced.close();
} catch (error) {
  failures.push(error);
} finally {
  await browser.close();
}
if (failures.length) {
  for (const failure of failures) console.error(failure);
  process.exitCode = 1;
} else {
  console.log("Landing reveal visual browser tests passed for desktop, mobile and reduced-motion.");
}
