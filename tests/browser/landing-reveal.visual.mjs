import { chromium } from "playwright";
import assert from "node:assert/strict";

const browser = await chromium.launch({ headless: true });
try {
  for (const viewport of [{name:"desktop",width:1365,height:900},{name:"mobile",width:390,height:844}]) {
    const context=await browser.newContext({viewport:{width:viewport.width,height:viewport.height}});
    const page=await context.newPage();
    await page.goto("http://127.0.0.1:4173/",{waitUntil:"networkidle"});
    const state=await page.evaluate(()=>{
      const art=document.querySelector(".landing-envelope-art");
      const motion=document.querySelector(".landing-envelope-motion");
      const seal=document.querySelector(".landing-envelope-seal");
      const animation=getComputedStyle(motion).animationName;
      const rect=art.getBoundingClientRect();
      const sealRect=seal.getBoundingClientRect();
      return {animation,visible:rect.width>0&&rect.height>0,sealVisible:sealRect.width>0&&sealRect.height>0,sealInsideMotion:motion.contains(seal),source:art.getAttribute("src"),overflow:document.documentElement.scrollWidth>document.documentElement.clientWidth};
    });
    assert.equal(state.source,"/assets/images/brand/landing-envelope-art.svg");
    assert.equal(state.animation,"landing-gift-bounce");
    assert.equal(state.visible,true);
    assert.equal(state.sealVisible,true);
    assert.equal(state.sealInsideMotion,true);
    assert.equal(state.overflow,false,viewport.name+": no horizontal overflow");
    await page.screenshot({path:`artifacts/landing-reveal/${viewport.name}-decorated-envelope.png`,fullPage:true});
    await context.close();
  }
  const reduced=await browser.newContext({viewport:{width:390,height:844},reducedMotion:"reduce"});
  const page=await reduced.newPage();
  await page.goto("http://127.0.0.1:4173/",{waitUntil:"networkidle"});
  const animation=await page.locator(".landing-envelope-motion").evaluate(el=>getComputedStyle(el).animationName);
  assert.equal(animation,"none");
  await reduced.close();
  console.log("Decorated closed-envelope landing hero checks passed.");
} finally { await browser.close(); }
