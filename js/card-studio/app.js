import{parseConciergeCardHandoff}from"./concierge-handoff.js";
import{parseDesignInstruction,updateCardCopy}from"./instruction-parser.js";import{composeGiftCardSvg}from"./svg-composer.js";
const instruction=document.querySelector("#card-instruction"),createButton=document.querySelector("#card-create"),updateButton=document.querySelector("#card-update-copy"),downloadButton=document.querySelector("#card-download"),useButton=document.querySelector("#card-use-for-gift"),preview=document.querySelector("#card-preview"),empty=document.querySelector("#card-preview-empty"),status=document.querySelector("#card-studio-status"),themeLabel=document.querySelector("#card-theme-label");
let design=null,currentSvg="",previewUrl=null;
const CARD_DESIGN_KEY="rewario.card-design.v1";
const CONCIERGE_HANDOFF_KEY="rewario.card-studio.concierge.v1";
try {
  const handoff = parseConciergeCardHandoff(localStorage.getItem(CONCIERGE_HANDOFF_KEY));
  localStorage.removeItem(CONCIERGE_HANDOFF_KEY);
  if (handoff) {
    instruction.value = handoff;
    announce("Your Rewario Concierge brief is ready. Review it, then create or refine your card.");
  }
} catch {
  // Card Studio remains usable if browser storage is unavailable.
}
function announce(message,kind="info"){status.textContent=message;status.dataset.kind=kind;}
function fields(){return{recipient:document.querySelector("#card-recipient").value,sender:document.querySelector("#card-sender").value,message:document.querySelector("#card-message").value};}
function saveDesign(){if(!design)return;localStorage.setItem(CARD_DESIGN_KEY,JSON.stringify({version:1,savedAt:new Date().toISOString(),design:{theme:design.theme,palette:design.palette,elements:[...design.elements],heartPlacement:design.heartPlacement,flowerPlacement:design.flowerPlacement,heartCount:design.heartCount,roseCount:design.roseCount,roseScale:design.roseScale}}));}
function render(){if(!design)return;saveDesign();currentSvg=composeGiftCardSvg({...design,...fields(),brandLogoHref:new URL("/assets/images/brand/logo.svg",window.location.origin).href});const blob=new Blob([currentSvg],{type:"image/svg+xml;charset=utf-8"});if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl=URL.createObjectURL(blob);preview.src=previewUrl;preview.hidden=false;empty.hidden=true;downloadButton.disabled=false;useButton.disabled=false;themeLabel.textContent=design.theme+" · "+design.palette;}
createButton.addEventListener("click",()=>{try{design=parseDesignInstruction(instruction.value,design);render();announce("Your card is ready. Add your personal message or describe another change to refine it.","success");}catch(error){announce(error.message||"We couldn't interpret that design instruction.","error");}});
updateButton.addEventListener("click",()=>{try{if(!design)throw new Error("Describe your design first.");design=updateCardCopy(design,fields());render();announce("Your card text has been updated.","success");}catch(error){announce(error.message,"error");}});
downloadButton.addEventListener("click",()=>{if(!currentSvg)return;const url=URL.createObjectURL(new Blob([currentSvg],{type:"image/svg+xml;charset=utf-8"})),link=document.createElement("a");link.href=url;link.download="rewario-personalised-gift-card.svg";document.body.append(link);link.click();link.remove();URL.revokeObjectURL(url);announce("Your personalised card has been downloaded.","success");});
useButton.addEventListener("click",()=>{if(!design)return;saveDesign();announce("Your card design is saved. Return to the gift form tab to continue.","success");});
for(const id of["card-recipient","card-sender","card-message"])document.querySelector("#"+id).addEventListener("input",()=>{if(design)try{render();}catch(error){announce(error.message,"error");}});
globalThis.addEventListener?.("pagehide",()=>{if(previewUrl)URL.revokeObjectURL(previewUrl);});
