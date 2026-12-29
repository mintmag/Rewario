import { listVtuDataBundles, normaliseNigerianMobileNumber, validateAirtimePreviewRequest, authorizeVtuPurchase, purchaseVtu } from "/js/services/vtu.service.js";

const form=document.querySelector("#value-service-form");
const status=document.querySelector("#value-form-status");
const network=document.querySelector("#value-network");
const phone=document.querySelector("#value-phone");
const amount=document.querySelector("#value-amount");
const airtimeFields=document.querySelector("#airtime-fields");
const dataFields=document.querySelector("#data-fields");
const bundle=document.querySelector("#value-bundle");
const bundleStatus=document.querySelector("#value-bundle-status");
const submit=document.querySelector("#value-preview-submit");
const preview=document.querySelector("#value-request-preview");
const tabs=[...document.querySelectorAll("[data-mode]")];
let mode="airtime",catalogueNetwork="",catalogueBundles=[],catalogueRequest=0;

function announce(message,kind="info"){status.textContent=message;status.dataset.kind=kind;}
function money(value){return new Intl.NumberFormat("en-NG",{style:"currency",currency:"NGN",maximumFractionDigits:2}).format(value);}
function renderBundles(){
  const selected=bundle.value;
  bundle.replaceChildren(new Option("Choose a data bundle",""));
  for(const item of catalogueBundles)bundle.add(new Option(item.name+" — "+money(item.amountMinor/100),item.code));
  if(catalogueBundles.some(item=>item.code===selected))bundle.value=selected;
  bundle.disabled=!catalogueBundles.length;
  submit.disabled=mode==="data"&&!bundle.value;
}
async function loadBundles(){
  const selectedNetwork=network.value,request=++catalogueRequest;
  catalogueNetwork="";catalogueBundles=[];renderBundles();
  if(!selectedNetwork){bundleStatus.textContent="Choose a network to load its current data bundles.";return;}
  bundleStatus.textContent="Loading current bundles…";
  try{
    const result=await listVtuDataBundles(selectedNetwork);
    if(request!==catalogueRequest||mode!=="data"||network.value!==selectedNetwork)return;
    catalogueNetwork=result.network;catalogueBundles=result.bundles;renderBundles();
    bundleStatus.textContent=catalogueBundles.length?"Current bundles and prices supplied by the provider.":"No bundles are currently available.";
  }catch(error){if(request!==catalogueRequest)return;bundleStatus.textContent=error.message;announce(error.message,"error");}
}
function setMode(next){
  if(!["airtime","data"].includes(next))return;
  mode=next;preview.hidden=true;
  for(const tab of tabs){const active=tab.dataset.mode===mode;tab.classList.toggle("is-active",active);tab.setAttribute("aria-pressed",String(active));}
  airtimeFields.hidden=mode!=="airtime";dataFields.hidden=mode!=="data";amount.disabled=mode!=="airtime";
  if(mode==="airtime"){catalogueRequest++;submit.disabled=false;submit.textContent="Review airtime";announce("Enter the recipient and amount to review your airtime purchase.");}
  else{submit.textContent="Review data bundle";announce("Choose a network to load its current data bundles.");void loadBundles();}
}
for(const tab of tabs)tab.addEventListener("click",()=>setMode(tab.dataset.mode));
network.addEventListener("change",()=>{preview.hidden=true;if(mode==="data")void loadBundles();});
bundle.addEventListener("change",()=>{submit.disabled=mode==="data"&&!bundle.value;preview.hidden=true;});

function showReview(intent){
  preview.replaceChildren();
  const heading=document.createElement("h3");heading.textContent="Review your purchase";
  const list=document.createElement("dl");
  const rows=[["Service",intent.serviceType==="airtime"?"Airtime":"Data bundle"],["Network",network.options[network.selectedIndex].text],["Recipient",intent.recipient],...(intent.serviceType==="data"?[["Bundle",intent.bundleName]]:[]),["Amount",money(intent.amountMinor/100)],["Payment method","Rewario Credit"]];
  for(const [name,value] of rows){const dt=document.createElement("dt"),dd=document.createElement("dd");dt.textContent=name;dd.textContent=value;list.append(dt,dd);}
  const note=document.createElement("p");note.className="bill-preview-note";note.textContent="A fresh transaction PIN is required. Your credit is reserved only when the purchase is submitted; provider confirmation determines the final status.";
  const pinWrap=document.createElement("div");pinWrap.className="value-pin-confirm";
  const label=document.createElement("label");label.htmlFor="vtu-transaction-pin";label.textContent="Transaction PIN";
  const pin=document.createElement("input");pin.id="vtu-transaction-pin";pin.type="password";pin.inputMode="numeric";pin.autocomplete="off";pin.maxLength=6;pin.pattern="[0-9]{6}";pin.placeholder="Six-digit PIN";
  const confirm=document.createElement("button");confirm.type="button";confirm.className="button button-primary value-submit";confirm.textContent="Confirm and purchase";
  confirm.addEventListener("click",()=>confirmPurchase(intent,pin,confirm));
  pinWrap.append(label,pin,confirm);preview.append(heading,list,note,pinWrap);preview.hidden=false;
}
async function confirmPurchase(intent,pinInput,button){
  if(!/^\d{6}$/.test(pinInput.value)){announce("Enter your six-digit transaction PIN.","error");pinInput.focus();return;}
  button.disabled=true;pinInput.disabled=true;announce("Verifying your transaction PIN…");
  try{
    const token=await authorizeVtuPurchase({...intent,pin:pinInput.value});
    pinInput.value="";announce("PIN verified. Submitting your purchase…");
    const result=await purchaseVtu({...intent,authorizationToken:token,idempotencyKey:"rw-vtu-"+crypto.randomUUID()});
    const final=["success","successful","delivered","completed"].includes(String(result.status).toLowerCase());
    const message=final
      ?"Your purchase was confirmed by the provider. Reference: "+result.transaction_id
      :"Your purchase is being reconciled. Reference: "+result.transaction_id+". Check Purchase History before trying again.";
    announce(message,final?"success":"info");
    const resultText=document.createElement("p");resultText.className="value-purchase-result";resultText.textContent=message;preview.append(resultText);
  }catch(error){
    pinInput.value="";pinInput.disabled=false;button.disabled=false;
    if(error.code==="TRANSACTION_PIN_SETUP_REQUIRED")announce("Set up your transaction PIN in Account Profile before making a purchase.","error");
    else if(error.code==="INSUFFICIENT_REWARIO_CREDIT")announce("Your Rewario Credit is insufficient. Add funds, then return and confirm again with your PIN.","error");
    else announce(error.message||"The purchase could not be completed. Check Purchase History before retrying.","error");
  }
}
form?.addEventListener("submit",event=>{
  event.preventDefault();preview.hidden=true;
  if(!["mtn","airtel","glo","9mobile"].includes(network.value)){announce("Choose a supported mobile network.","error");network.focus();return;}
  let recipient;try{recipient=normaliseNigerianMobileNumber(phone.value);}catch(error){announce(error.message,"error");phone.focus();return;}
  let intent;
  if(mode==="data"){
    const selected=catalogueBundles.find(item=>item.code===bundle.value);
    if(!selected||catalogueNetwork!==network.value){announce("Choose a current data bundle before continuing.","error");return;}
    intent={serviceType:"data",network:network.value,recipient,amountMinor:selected.amountMinor,productCode:selected.code,bundleName:selected.name};
  }else{
    const naira=Number(amount.value);
    try{validateAirtimePreviewRequest({network:network.value,phone:phone.value,amountNaira:naira});}
    catch(error){announce(error.message,"error");amount.focus();return;}
    intent={serviceType:"airtime",network:network.value,recipient,amountMinor:Math.round(naira*100)};
  }
  showReview(intent);announce("Review the details and confirm with your transaction PIN.");
});
setMode("airtime");
