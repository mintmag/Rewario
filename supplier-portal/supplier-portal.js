import { getRuntimeConfig } from "../js/config.js";
import { getSupabaseClient } from "../js/supabase.js";
import { signOut } from "../js/auth.js";
const config=getRuntimeConfig(),supabase=getSupabaseClient();
const status=document.querySelector("#supplier-status"),authPanel=document.querySelector("#supplier-auth"),workspace=document.querySelector("#supplier-workspace"),select=document.querySelector("#supplier-select");
const teamPanel=document.querySelector("#supplier-team"),membersBox=document.querySelector("#supplier-members"),invitesBox=document.querySelector("#supplier-invitations");
let activeSupplierId="",teamBusy=false,activeCapabilities={dispatch:false,manageProducts:false,managePrices:false,manageInventory:false},supplierCurrencies=[],offerSubmissionFingerprint="",offerSubmissionKey="",proposalSubmissionFingerprint="",proposalSubmissionKey="",changeFingerprint="",changeKey="";
async function getToken(){const {data,error}=await supabase.auth.getSession();if(error||!data?.session?.access_token)throw new Error("Your secure session has expired. Sign in again.");return data.session.access_token;}
function message(node,text){node.textContent=text;}
async function api(path,options={}){const response=await fetch(new URL(path,config.supabaseUrl),{...options,headers:{Authorization:"Bearer "+await getToken(),Accept:"application/json",...(options.headers||{})},cache:"no-store",credentials:"omit",redirect:"error"});let payload;try{payload=await response.json();}catch{throw new Error("The supplier service returned an unreadable response.");}if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"Supplier request failed.");return payload.data;}
async function loadAccounts(){const data=await api("/functions/v1/supplier-portal-access");select.replaceChildren();for(const membership of data.memberships||[]){const supplier=(data.suppliers||[]).find(x=>x.id===membership.supplier_id);if(!supplier)continue;const option=document.createElement("option");option.value=supplier.id;option.textContent=supplier.trading_name||supplier.legal_business_name;select.append(option);}if(!select.options.length){status.textContent="No active supplier portal membership is linked to this account. A supplier invitation is required.";workspace.hidden=true;return;}activeSupplierId=select.value;await loadSupplier();}
async function loadSupplier(){status.textContent="Loading your supplier workspace…";try{const data=await api("/functions/v1/supplier-portal-access?supplierId="+encodeURIComponent(activeSupplierId));const s=data.supplier,m=data.membership;document.querySelector("#supplier-name").textContent=s.trading_name||s.legal_business_name;document.querySelector("#supplier-reference").textContent=s.supplier_reference;document.querySelector("#supplier-role").textContent="Your access role: "+String(m.member_role).replaceAll("_"," ");document.querySelector("#supplier-state").textContent=s.supplier_status;document.querySelector("#supplier-verification").textContent=s.verification_status;document.querySelector("#supplier-agreement").textContent=s.agreement_status;teamPanel.hidden=data.capabilities?.manageTeam!==true;activeCapabilities={dispatch:data.membership?.member_role==="owner"||data.membership?.member_role==="manager"||data.membership?.can_manage_inventory===true,manageProducts:data.membership?.member_role==="owner"||data.membership?.member_role==="manager"||data.membership?.can_manage_products===true,managePrices:data.membership?.member_role==="owner"||data.membership?.member_role==="manager"||data.membership?.can_manage_prices===true,manageInventory:data.membership?.member_role==="owner"||data.membership?.member_role==="manager"||data.membership?.can_manage_inventory===true};workspace.hidden=false;status.textContent="Supplier workspace loaded. Your access is limited to this supplier account.";await Promise.all([loadProcurementOrders(),loadSupplierCatalogue(),loadSupplierFinance()]);if(!teamPanel.hidden)await loadTeam();}catch(e){status.textContent=e instanceof Error?e.message:"Supplier workspace could not be loaded.";}}

function formatMoneyMinor(value,currency){
  try{
    const amount=Number(BigInt(String(value||"0")))/100;
    return new Intl.NumberFormat("en-NG",{style:"currency",currency:String(currency||"NGN"),maximumFractionDigits:2}).format(amount);
  }catch{return String(currency||"NGN")+" —";}
}
function orderDate(value){
  if(!value)return "Not yet scheduled";
  const date=new Date(value);
  return Number.isNaN(date.getTime())?"Date to be confirmed":date.toLocaleDateString("en-NG",{day:"numeric",month:"short",year:"numeric"});
}
function renderPurchaseOrders(orders){
  const list=document.querySelector("#supplier-orders-list");
  list.replaceChildren();
  if(!orders.length){const empty=document.createElement("p");empty.className="supplier-orders-empty";empty.textContent="There are no purchase orders for this supplier account yet.";list.append(empty);return;}
  for(const order of orders){
    const card=document.createElement("article");card.className="supplier-order-card";
    const heading=document.createElement("div");heading.className="supplier-order-heading";
    const title=document.createElement("strong");title.textContent=order.reference||"Purchase order";
    const state=document.createElement("span");state.className="supplier-order-state";state.textContent=String(order.status||"pending").replaceAll("_"," ");
    heading.append(title,state);card.append(heading);
    const meta=document.createElement("p");meta.className="supplier-order-meta";
    meta.textContent=(order.supplierReference?"Your reference: "+order.supplierReference+" · ":"")+"Expected delivery: "+orderDate(order.expectedDeliveryAt);
    card.append(meta);
    const table=document.createElement("div");table.className="supplier-order-lines";
    for(const item of order.items||[]){
      const line=document.createElement("div");line.className="supplier-order-line";
      const product=document.createElement("div"),name=document.createElement("strong"),detail=document.createElement("small");
      name.textContent=item.productName||"Product";
      const variant=item.variant&&typeof item.variant==="object"?Object.entries(item.variant).map(([k,v])=>k+": "+String(v)).join(" · "):"";
      detail.textContent=[item.supplierSku?"SKU "+item.supplierSku:"",variant].filter(Boolean).join(" · ");
      product.append(name,detail);
      const qty=document.createElement("span");qty.textContent="Ordered "+item.quantityOrdered+" · Acknowledged "+item.quantityAcknowledged+" · Shipped "+item.quantityShipped;
      const price=document.createElement("strong");price.className="supplier-order-price";price.textContent=formatMoneyMinor(item.unitCostMinor,order.currency)+" / unit";
      const itemState=document.createElement("small");itemState.textContent=String(item.status||"pending").replaceAll("_"," ");
      line.append(product,qty,price,itemState);table.append(line);
    }
    card.append(table);
    const dates=document.createElement("p");dates.className="supplier-order-dates";
    dates.textContent="Ordered: "+orderDate(order.orderedAt)+" · Confirmed: "+orderDate(order.confirmedAt)+" · Shipped: "+orderDate(order.shippedAt)+" · Received: "+orderDate(order.receivedAt);
    card.append(dates);

    const shipments=Array.isArray(order.shipments)?order.shipments:[];
    if(shipments.length){
      const shipmentHeading=document.createElement("h4");shipmentHeading.textContent="Shipment records";card.append(shipmentHeading);
      for(const shipment of shipments){
        const line=document.createElement("p");line.className="supplier-order-meta";
        line.textContent=shipment.reference+" · "+shipment.carrier+" · "+shipment.status.replaceAll("_"," ")+" · Tracking "+shipment.trackingReference+" · ETA "+orderDate(shipment.estimatedArrivalAt);
        card.append(line);
      }
    }
    const awaitingDispatch=(order.status==="acknowledged"||order.status==="confirmed"||order.status==="partially_shipped")&&
      (order.items||[]).some(item=>Number(item.quantityAcknowledged)>Number(item.quantityShipped));
    if(activeCapabilities.dispatch&&awaitingDispatch){
      const form=document.createElement("form");form.className="supplier-dispatch-form";
      const heading=document.createElement("h4");heading.textContent="Register dispatch";
      const carrierLabel=document.createElement("label");carrierLabel.textContent="Carrier / delivery company";
      const carrier=document.createElement("input");carrier.required=true;carrier.maxLength=100;carrier.placeholder="Carrier name";
      carrierLabel.append(carrier);
      const trackingLabel=document.createElement("label");trackingLabel.textContent="Tracking reference";
      const tracking=document.createElement("input");tracking.required=true;tracking.maxLength=120;tracking.placeholder="Shipment tracking number";
      trackingLabel.append(tracking);
      const etaLabel=document.createElement("label");etaLabel.textContent="Estimated arrival";
      const eta=document.createElement("input");eta.type="date";eta.required=true;
      const today=new Date();const minDate=new Date(today.getTime()-today.getTimezoneOffset()*60000).toISOString().slice(0,10);eta.min=minDate;
      etaLabel.append(eta);
      const notesLabel=document.createElement("label");notesLabel.textContent="Shipment note (optional)";
      const notes=document.createElement("textarea");notes.rows=2;notes.maxLength=500;notes.placeholder="Optional dispatch note";notesLabel.append(notes);
      const submit=document.createElement("button");submit.type="submit";submit.textContent="Confirm dispatch";submit.className="supplier-dispatch-submit";
      form.append(heading,carrierLabel,trackingLabel,etaLabel,notesLabel,submit);
      form.addEventListener("submit",async event=>{
        event.preventDefault();if(!eta.value)return;
        const estimatedArrivalAt=new Date(eta.value+"T12:00:00.000Z");
        if(Number.isNaN(estimatedArrivalAt.getTime())||estimatedArrivalAt.getTime()<Date.now()){message(document.querySelector("#supplier-orders-status"),"Choose a future estimated arrival date.");return;}
        submit.disabled=true;message(document.querySelector("#supplier-orders-status"),"Registering shipment securely…");
        try{
          const result=await api("/functions/v1/supplier-procurement-dispatch",{method:"POST",headers:{"Content-Type":"application/json"},body:{
            supplierId:activeSupplierId,orderId:order.id,expectedUpdatedAt:order.updatedAt,
            idempotencyKey:crypto.randomUUID(),carrierName:carrier.value.trim(),
            trackingReference:tracking.value.trim(),estimatedArrivalAt:estimatedArrivalAt.toISOString(),
            notes:notes.value.trim()||null
          }});
          message(document.querySelector("#supplier-orders-status"),"Dispatch recorded: "+result.shipment_reference+". Rewario will confirm receipt and inspection.");
          await loadProcurementOrders();
        }catch(error){message(document.querySelector("#supplier-orders-status"),error instanceof Error?error.message:"Dispatch could not be registered.");submit.disabled=false;}
      });
      card.append(form);
    }
    list.append(card);
  }
}
async function loadProcurementOrders(){
  const state=document.querySelector("#supplier-orders-status"),list=document.querySelector("#supplier-orders-list"),button=document.querySelector("#supplier-orders-refresh");
  if(!state||!list||!activeSupplierId)return;
  if(button)button.disabled=true;
  state.textContent="Loading purchase orders…";
  try{
    const data=await api("/functions/v1/supplier-procurement-orders?supplierId="+encodeURIComponent(activeSupplierId));
    renderPurchaseOrders(data.orders||[]);
    state.textContent=data.hasMore?"Showing the latest 50 purchase orders.":"Purchase order information is up to date.";
  }catch(error){
    list.replaceChildren();
    state.textContent=error instanceof Error?error.message:"Purchase orders could not be loaded.";
  }finally{if(button)button.disabled=false;}
}
function toMinorUnits(value,currencyCode){
  const currency=supplierCurrencies.find(item=>item.currency_code===currencyCode);
  const exponent=Number(currency?.minor_unit_exponent??2);
  const amount=Number(value);
  if(!Number.isFinite(amount)||amount<0)throw new Error("Enter a valid non-negative price.");
  const factor=10**exponent,minor=Math.round(amount*factor);
  if(!Number.isSafeInteger(minor))throw new Error("The entered price is too large.");
  return minor;
}
function fillSelect(node,items,placeholder,render){
  node.replaceChildren(new Option(placeholder,""));
  for(const item of items){const option=document.createElement("option");option.value=item.id||item.currency_code;option.textContent=render(item);node.append(option);}
}
function renderSupplierCatalogue(data){
  const productSelect=document.querySelector("#supplier-offer-product");
  const products=data.products||[];
  fillSelect(productSelect,products,"Choose a published Rewario product",p=>p.product_name+" · "+p.product_reference);
  const currencies=data.currencies||[];supplierCurrencies=currencies;
  const currencyLabel=c=>c.currency_code+" · "+c.currency_name;
  for(const id of ["#supplier-offer-currency","#supplier-proposal-currency"]){
    const node=document.querySelector(id);node.replaceChildren(new Option(id.includes("offer")?"Choose currency":"Not supplied yet",""));
    for(const currency of currencies){const option=document.createElement("option");option.value=currency.currency_code;option.textContent=currencyLabel(currency);node.append(option);}
    if(currencies.some(x=>x.currency_code==="NGN"))node.value="NGN";
  }
  fillSelect(document.querySelector("#supplier-proposal-category"),data.categories||[],"Rewario to classify",x=>x.category_name);
  const changeOffer=document.querySelector("#supplier-change-offer");
  fillSelect(changeOffer,data.offers||[],"Choose your supplier offer",offer=>(offer.product?.product_name||"Product offer")+" · "+offer.offer_reference);
  const changeForm=document.querySelector("#supplier-offer-change-form");
  document.querySelector("#supplier-change-price").disabled=!activeCapabilities.managePrices;
  for(const id of ["#supplier-change-stock","#supplier-change-quantity","#supplier-change-lead","#supplier-change-valid-until"])document.querySelector(id).disabled=!activeCapabilities.manageInventory;
  for(const control of changeForm.elements)if(control.type==="submit")control.disabled=!(activeCapabilities.managePrices||activeCapabilities.manageInventory);
  const changeList=document.querySelector("#supplier-change-requests-list");changeList.replaceChildren();
  for(const request of data.change_requests||[]){
    const card=document.createElement("article");card.className="supplier-list-card";
    const title=document.createElement("strong");title.textContent=request.request_reference;
    const details=document.createElement("small");details.textContent=Object.entries(request.proposed_changes||{}).map(([key,value])=>key.replaceAll("_"," ")+": "+String(value??"not specified")).join(" · ");
    const state=document.createElement("span");state.className="supplier-order-state";state.textContent=String(request.request_status).replaceAll("_"," ");
    card.append(title,details,state);changeList.append(card);
  }
  if(!changeList.children.length){const empty=document.createElement("p");empty.textContent="No price or stock update requests have been submitted.";changeList.append(empty);}
  window.__rewarioSupplierOffers=data.offers||[];
  const offers=document.querySelector("#supplier-offers-list");offers.replaceChildren();
  for(const offer of data.offers||[]){
    const card=document.createElement("article");card.className="supplier-list-card";
    const title=document.createElement("strong");title.textContent=offer.product?.product_name||"Rewario product offer";
    const meta=document.createElement("small");meta.textContent=[offer.offer_reference,offer.product?.product_reference,formatMoneyMinor(offer.supplier_price_minor,offer.currency_code),String(offer.stock_status).replaceAll("_"," "),offer.available_quantity===null?"Quantity not confirmed":"Available: "+offer.available_quantity,"MOQ: "+offer.minimum_order_quantity,"Lead time: "+(offer.lead_time_days??"Not stated")+" days"].filter(Boolean).join(" · ");
    const state=document.createElement("span");state.className="supplier-order-state";state.textContent=String(offer.offer_status).replaceAll("_"," ");
    card.append(title,meta,state);offers.append(card);
  }
  if(!offers.children.length){const empty=document.createElement("p");empty.textContent="No supplier offers have been submitted for this account.";offers.append(empty);}
  const submissions=document.querySelector("#supplier-submissions-list");submissions.replaceChildren();
  for(const item of data.submissions||[]){
    const card=document.createElement("article");card.className="supplier-list-card";
    const title=document.createElement("strong");title.textContent=item.proposed_product_name;
    const meta=document.createElement("small");meta.textContent=[item.submission_reference,item.proposed_brand_name,item.proposed_currency_code,item.proposed_supplier_price_minor===null?"":formatMoneyMinor(item.proposed_supplier_price_minor,item.proposed_currency_code)].filter(Boolean).join(" · ");
    const state=document.createElement("span");state.className="supplier-order-state";state.textContent=String(item.submission_status).replaceAll("_"," ");
    card.append(title,meta,state);submissions.append(card);
  }
  if(!submissions.children.length){const empty=document.createElement("p");empty.textContent="No new product proposals have been submitted for this account.";submissions.append(empty);}
  const offerForm=document.querySelector("#supplier-offer-form"),proposalForm=document.querySelector("#supplier-product-proposal-form");
  for(const form of [offerForm,proposalForm]){for(const control of form.elements)control.disabled=!activeCapabilities.manageProducts;}
  if(!activeCapabilities.manageProducts)message(document.querySelector("#supplier-catalogue-status"),"Your current supplier role is view-only for catalogue submissions. Ask your supplier owner to grant product-management permission.");
  else message(document.querySelector("#supplier-catalogue-status"),"Published Rewario products and your supplier submissions are ready. Rewario approval is required before any offer becomes purchasable.");
}
async function loadSupplierCatalogue(){
  const state=document.querySelector("#supplier-catalogue-status");
  const refresh=document.querySelector("#supplier-catalogue-refresh");
  if(refresh)refresh.disabled=true;
  message(state,"Loading published products and your supplier submissions…");
  try{
    const data=await api("/functions/v1/supplier-catalogue?supplierId="+encodeURIComponent(activeSupplierId));
    renderSupplierCatalogue(data);
  }catch(error){message(state,error instanceof Error?error.message:"Supplier catalogue could not be loaded.");}
  finally{if(refresh)refresh.disabled=false;}
}
function idempotencyFor(action,payload){
  const fingerprint=JSON.stringify(payload);
  const isOffer=action==="offer_existing";
  if(isOffer){if(fingerprint!==offerSubmissionFingerprint){offerSubmissionFingerprint=fingerprint;offerSubmissionKey=crypto.randomUUID();}return offerSubmissionKey;}
  if(fingerprint!==proposalSubmissionFingerprint){proposalSubmissionFingerprint=fingerprint;proposalSubmissionKey=crypto.randomUUID();}
  return proposalSubmissionKey;
}
async function submitSupplierCatalogue(action,payload,form,button){
  button.disabled=true;message(document.querySelector("#supplier-catalogue-status"),"Submitting your information securely…");
  try{
    const data=await api("/functions/v1/supplier-catalogue-submit",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...payload,action,supplier_id:activeSupplierId,idempotency_key:idempotencyFor(action,payload)})});
    if(action==="offer_existing"){offerSubmissionFingerprint="";offerSubmissionKey="";}else{proposalSubmissionFingerprint="";proposalSubmissionKey="";}
    form.reset();
    message(document.querySelector("#supplier-catalogue-status"),(data.offer_reference||data.submission_reference)+" submitted. Rewario review is required before activation.");
    await loadSupplierCatalogue();
  }catch(error){message(document.querySelector("#supplier-catalogue-status"),error instanceof Error?error.message:"Your supplier submission could not be completed.");}
  finally{button.disabled=!activeCapabilities.manageProducts;}
}
function bindSupplierCatalogueForms(){document.querySelector("#supplier-offer-change-form").addEventListener("submit",async event=>{
  event.preventDefault();
  const form=event.currentTarget,button=form.querySelector('button[type="submit"]');
  try{
    const offer=(window.__rewarioSupplierOffers||[]).find(item=>item.id===document.querySelector("#supplier-change-offer").value);
    if(!offer)throw new Error("Choose one of your supplier offers.");
    const changes={};
    const price=document.querySelector("#supplier-change-price").value;
    const stock=document.querySelector("#supplier-change-stock").value;
    const quantity=document.querySelector("#supplier-change-quantity").value;
    const lead=document.querySelector("#supplier-change-lead").value;
    const valid=document.querySelector("#supplier-change-valid-until").value;
    if(price!=="")changes.supplier_price_minor=toMinorUnits(price,offer.currency_code);
    if(stock!=="")changes.stock_status=stock;
    if(quantity!=="")changes.available_quantity=Number(quantity);
    if(lead!=="")changes.lead_time_days=Number(lead);
    if(valid!=="")changes.valid_until=new Date(valid).toISOString();
    if(!Object.keys(changes).length)throw new Error("Enter at least one price or stock change.");
    if(Object.hasOwn(changes,"supplier_price_minor")&&!activeCapabilities.managePrices)throw new Error("Your role does not include price management.");
    if(Object.keys(changes).some(key=>key!=="supplier_price_minor")&&!activeCapabilities.manageInventory)throw new Error("Your role does not include inventory management.");
    const fingerprint=JSON.stringify({offer_id:offer.id,changes});
    if(fingerprint!==changeFingerprint){changeFingerprint=fingerprint;changeKey=crypto.randomUUID();}
    button.disabled=true;
    message(document.querySelector("#supplier-catalogue-status"),"Submitting your commercial update for Rewario review…");
    const result=await api("/functions/v1/supplier-offer-change-request",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({supplier_id:activeSupplierId,offer_id:offer.id,changes,idempotency_key:changeKey})});
    changeFingerprint="";changeKey="";form.reset();
    message(document.querySelector("#supplier-catalogue-status"),result.request_reference+" submitted. Current approved values remain unchanged until Rewario approves the update.");
    await loadSupplierCatalogue();
  }catch(error){message(document.querySelector("#supplier-catalogue-status"),error instanceof Error?error.message:"The supplier update could not be submitted.");}
  finally{button.disabled=!(activeCapabilities.managePrices||activeCapabilities.manageInventory);}
});

  document.querySelector("#supplier-offer-form").addEventListener("submit",async event=>{
    event.preventDefault();const form=event.currentTarget,button=form.querySelector('button[type="submit"]');
    try{
      const currency=document.querySelector("#supplier-offer-currency").value;
      const payload={
        product_id:document.querySelector("#supplier-offer-product").value,
        supplier_sku:document.querySelector("#supplier-offer-sku").value.trim(),
        supplier_product_name:document.querySelector("#supplier-offer-name").value.trim(),
        supplier_description:document.querySelector("#supplier-offer-description").value.trim(),
        currency_code:currency,
        supplier_price_minor:toMinorUnits(document.querySelector("#supplier-offer-price").value,currency),
        recommended_retail_price_minor:document.querySelector("#supplier-offer-retail").value?toMinorUnits(document.querySelector("#supplier-offer-retail").value,currency):null,
        minimum_order_quantity:Number(document.querySelector("#supplier-offer-minimum").value),
        stock_status:document.querySelector("#supplier-offer-stock").value,
        available_quantity:document.querySelector("#supplier-offer-quantity").value===""?null:Number(document.querySelector("#supplier-offer-quantity").value),
        lead_time_days:document.querySelector("#supplier-offer-lead").value===""?null:Number(document.querySelector("#supplier-offer-lead").value),
        valid_until:document.querySelector("#supplier-offer-valid-until").value||null
      };
      await submitSupplierCatalogue("offer_existing",payload,form,button);
    }catch(error){message(document.querySelector("#supplier-catalogue-status"),error instanceof Error?error.message:"Check the offer details and try again.");}
  });
  document.querySelector("#supplier-product-proposal-form").addEventListener("submit",async event=>{
    event.preventDefault();const form=event.currentTarget,button=form.querySelector('button[type="submit"]');
    try{
      const currency=document.querySelector("#supplier-proposal-currency").value;
      const payload={
        product_name:document.querySelector("#supplier-proposal-name").value.trim(),
        category_id:document.querySelector("#supplier-proposal-category").value||null,
        brand_name:document.querySelector("#supplier-proposal-brand").value.trim(),
        description:document.querySelector("#supplier-proposal-description").value.trim(),
        product_type:document.querySelector("#supplier-proposal-type").value,
        supplier_sku:document.querySelector("#supplier-proposal-sku").value.trim(),
        barcode:document.querySelector("#supplier-proposal-barcode").value.trim(),
        currency_code:currency||null,
        supplier_price_minor:document.querySelector("#supplier-proposal-price").value?toMinorUnits(document.querySelector("#supplier-proposal-price").value,currency):null,
        specifications:{}
      };
      await submitSupplierCatalogue("propose_new",payload,form,button);
    }catch(error){message(document.querySelector("#supplier-catalogue-status"),error instanceof Error?error.message:"Check the product details and try again.");}
  });
}
bindSupplierCatalogueForms();

async function loadTeam(){if(teamBusy||!activeSupplierId)return;teamBusy=true;try{const data=await api("/functions/v1/admin-supplier-memberships?supplierId="+encodeURIComponent(activeSupplierId));membersBox.replaceChildren();invitesBox.replaceChildren();for(const m of data.memberships||[]){const article=document.createElement("article"),info=document.createElement("div"),name=document.createElement("strong"),meta=document.createElement("small");name.textContent=m.member_email||m.user_id;meta.textContent=String(m.member_role).replaceAll("_"," ")+" · "+m.membership_status;info.append(name,meta);article.append(info);membersBox.append(article);}for(const invite of data.invitations||[]){const article=document.createElement("article"),info=document.createElement("div"),name=document.createElement("strong"),meta=document.createElement("small");name.textContent=invite.target_email;meta.textContent=invite.invitation_reference+" · "+invite.member_role+" · "+invite.invitation_status;info.append(name,meta);article.append(info);if(invite.invitation_status==="pending"&&data.capabilities?.revoke){const button=document.createElement("button");button.type="button";button.textContent="Revoke";button.addEventListener("click",()=>revokeInvite(invite.id,button));article.append(button);}invitesBox.append(article);}if(!membersBox.children.length){const p=document.createElement("p");p.textContent="No active team members are listed.";membersBox.append(p);}if(!invitesBox.children.length){const p=document.createElement("p");p.textContent="No invitations recorded.";invitesBox.append(p);}}catch(e){message(document.querySelector("#invite-status"),e instanceof Error?e.message:"Team records unavailable.");}finally{teamBusy=false;}}
async function revokeInvite(invitationId,button){button.disabled=true;try{await api("/functions/v1/admin-supplier-memberships",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"revoke_invitation",invitationId})});message(document.querySelector("#invite-status"),"Invitation revoked.");await loadTeam();}catch(e){message(document.querySelector("#invite-status"),e instanceof Error?e.message:"Invitation could not be revoked.");button.disabled=false;}}
document.querySelector("#supplier-invite-form").addEventListener("submit",async event=>{event.preventDefault();const submit=event.currentTarget.querySelector('button[type="submit"]'),email=document.querySelector("#invite-email").value.trim().toLowerCase(),role=document.querySelector("#invite-role").value;submit.disabled=true;message(document.querySelector("#invite-status"),"Creating secure invitation…");try{const data=await api("/functions/v1/admin-supplier-memberships",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"create_invitation",supplierId:activeSupplierId,email,role,canManageProducts:document.querySelector("#invite-products").checked,canManageInventory:document.querySelector("#invite-inventory").checked,canManagePrices:document.querySelector("#invite-prices").checked,canManageStaff:document.querySelector("#invite-staff").checked})});document.querySelector("#invite-token").value=data.invitationToken;document.querySelector("#invite-token-panel").hidden=false;document.querySelector("#supplier-invite-form").reset();message(document.querySelector("#invite-status"),data.delivery);await loadTeam();}catch(e){message(document.querySelector("#invite-status"),e instanceof Error?e.message:"Invitation could not be created.");}finally{submit.disabled=false;}});
document.querySelector("#team-refresh").addEventListener("click",loadTeam);
document.querySelector("#supplier-orders-refresh").addEventListener("click",loadProcurementOrders);
document.querySelector("#supplier-catalogue-refresh").addEventListener("click",loadSupplierCatalogue);
document.querySelector("#invite-copy").addEventListener("click",async()=>{const token=document.querySelector("#invite-token").value;try{await navigator.clipboard.writeText(token);message(document.querySelector("#invite-status"),"Invitation token copied. Send it only to the intended recipient.");}catch{document.querySelector("#invite-token").focus();document.querySelector("#invite-token").select();message(document.querySelector("#invite-status"),"Select and copy the invitation token manually.");}});
document.querySelector("#invite-token-close").addEventListener("click",()=>{document.querySelector("#invite-token").value="";document.querySelector("#invite-token-panel").hidden=true;});
select.addEventListener("change",async()=>{activeSupplierId=select.value;await loadSupplier();});
document.querySelector("#supplier-signout").addEventListener("click",async()=>{await signOut();globalThis.location.replace("/auth/login.html");});
async function start(){const {data,error}=await supabase.auth.getSession();if(error||!data?.session?.user){authPanel.hidden=false;status.textContent="Sign in with your verified Rewario account to continue.";return;}document.querySelector("#supplier-signout").hidden=false;try{await loadAccounts();}catch(e){status.textContent=e instanceof Error?e.message:"Supplier access could not be verified.";}}
await start();


let supplierFinanceOrders=[];
function supplierFinanceMoney(minor,currency){try{return new Intl.NumberFormat("en-NG",{style:"currency",currency:currency||"NGN"}).format(Number(BigInt(String(minor||"0")))/100);}catch{return String(currency||"NGN")+" —";}}
async function uploadSupplierInvoicePdf(invoiceId,file,button){
 if(!file||file.type!=="application/pdf"||file.size<8||file.size>10*1024*1024)throw new Error("Choose a valid PDF no larger than 10 MB.");
 if(!file.name.toLowerCase().endsWith(".pdf"))throw new Error("The supporting invoice file must use the .pdf extension.");
 button.disabled=true;message(document.querySelector("#supplier-finance-status"),"Uploading the invoice PDF securely…");
 try{
  const {data,error}=await supabase.auth.getSession();if(error||!data?.session?.access_token)throw new Error("Your secure session has expired. Sign in again.");
  const response=await fetch(new URL("/functions/v1/supplier-invoice-documents",config.supabaseUrl),{
   method:"POST",headers:{Authorization:"Bearer "+data.session.access_token,"X-Rewario-Action":"upload","X-Supplier-Id":activeSupplierId,"X-Invoice-Id":invoiceId,"X-File-Name":encodeURIComponent(file.name),"Content-Type":"application/pdf"},
   body:file,cache:"no-store",credentials:"omit",redirect:"error"
  });
  let payload;try{payload=await response.json()}catch{throw new Error("The invoice document service returned an unreadable response.");}
  if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"Invoice PDF upload failed.");
  message(document.querySelector("#supplier-finance-status"),"Invoice PDF uploaded. Rewario finance must verify the document before invoice approval.");
  await loadSupplierFinance();
 }finally{button.disabled=false;}
}
function renderSupplierFinance(data){
 supplierFinanceOrders=data.orders||[];
 const orderSelect=document.querySelector("#supplier-invoice-order"),currencySelect=document.querySelector("#supplier-invoice-currency");
 orderSelect.replaceChildren(new Option("Choose a Rewario purchase order",""));
 for(const order of supplierFinanceOrders){const option=new Option(order.procurement_reference+" · "+supplierFinanceMoney(order.total_cost_minor,order.currency_code),order.id);option.dataset.currency=order.currency_code;option.dataset.total=String(order.total_cost_minor);orderSelect.append(option);}
 const invoices=document.querySelector("#supplier-invoices-list");invoices.replaceChildren();
 for(const invoice of data.invoices||[]){
  const card=document.createElement("article");card.className="supplier-list-card";
  const title=document.createElement("strong");title.textContent=invoice.invoice_reference+" · "+invoice.supplier_invoice_number;
  const meta=document.createElement("small");meta.textContent=invoice.currency_code+" · "+supplierFinanceMoney(invoice.invoice_total_minor,invoice.currency_code)+" · Paid "+supplierFinanceMoney(invoice.paid_minor,invoice.currency_code)+" · Outstanding "+supplierFinanceMoney(invoice.outstanding_minor,invoice.currency_code);
  const state=document.createElement("span");state.className="supplier-order-state";state.textContent=String(invoice.invoice_status).replaceAll("_"," ");
  card.append(title,meta,state);
  const docs=(data.documents||[]).filter(doc=>doc.invoice_id===invoice.id);
  for(const doc of docs){const detail=document.createElement("small");detail.textContent="Supporting PDF "+doc.document_reference+" · "+String(doc.document_status).replaceAll("_"," ")+(doc.review_note?" · "+doc.review_note:"");card.append(detail);}
  if((!docs.length||docs[0].document_status==="rejected")&&["submitted","under_review"].includes(invoice.invoice_status)&&activeCapabilities.managePrices){
   const label=document.createElement("label");label.textContent="Upload supporting invoice PDF (maximum 10 MB)";
   const input=document.createElement("input");input.type="file";input.accept="application/pdf,.pdf";
   const upload=document.createElement("button");upload.type="button";upload.textContent="Upload PDF";upload.addEventListener("click",async()=>{try{await uploadSupplierInvoicePdf(invoice.id,input.files?.[0],upload)}catch(error){message(document.querySelector("#supplier-finance-status"),error instanceof Error?error.message:"Invoice PDF upload failed.");}});
   label.append(input);card.append(label,upload);
  }
  if(invoice.review_note){const note=document.createElement("small");note.textContent="Rewario note: "+invoice.review_note;card.append(note);}
  invoices.append(card);
 }
 if(!invoices.children.length)invoices.textContent="No invoices have been submitted for this supplier account.";
 const payments=document.querySelector("#supplier-payments-list");payments.replaceChildren();
 for(const payment of data.payments||[]){const card=document.createElement("article");card.className="supplier-list-card";const title=document.createElement("strong");title.textContent=payment.payment_reference;const meta=document.createElement("small");meta.textContent=payment.currency_code+" · "+supplierFinanceMoney(payment.amount_minor,payment.currency_code)+" · "+payment.payment_method.replaceAll("_"," ")+" · "+payment.external_reference+" · "+orderDate(payment.paid_at);card.append(title,meta);payments.append(card);}
 if(!payments.children.length)payments.textContent="No supplier settlement payments have been recorded.";
 const canSubmit=data.canSubmit===true;for(const control of document.querySelector("#supplier-invoice-form").elements)control.disabled=!canSubmit;
}
async function loadSupplierFinance(){
 const state=document.querySelector("#supplier-finance-status"),refresh=document.querySelector("#supplier-finance-refresh");if(!state||!activeSupplierId)return;
 if(refresh)refresh.disabled=true;state.textContent="Loading invoices and settlement history…";
 try{const data=await api("/functions/v1/supplier-finance?supplierId="+encodeURIComponent(activeSupplierId));renderSupplierFinance(data);state.textContent="Invoice and settlement records are up to date.";}
 catch(error){state.textContent=error instanceof Error?error.message:"Supplier finance records could not be loaded.";}
 finally{if(refresh)refresh.disabled=false;}
}
document.querySelector("#supplier-invoice-order"),currencySelect=document.querySelector("#supplier-invoice-currency");
 orderSelect.replaceChildren(new Option("Choose a Rewario purchase order",""));
 for(const order of supplierFinanceOrders){const option=new Option(order.procurement_reference+" · "+supplierFinanceMoney(order.total_cost_minor,order.currency_code),order.id);option.dataset.currency=order.currency_code;option.dataset.total=String(order.total_cost_minor);orderSelect.append(option);}
 const invoices=document.querySelector("#supplier-invoices-list");invoices.replaceChildren();
 for(const invoice of data.invoices||[]){const card=document.createElement("article");card.className="supplier-list-card";const title=document.createElement("strong");title.textContent=invoice.invoice_reference+" · "+invoice.supplier_invoice_number;const meta=document.createElement("small");meta.textContent=invoice.currency_code+" · "+supplierFinanceMoney(invoice.invoice_total_minor,invoice.currency_code)+" · Paid "+supplierFinanceMoney(invoice.paid_minor,invoice.currency_code)+" · Outstanding "+supplierFinanceMoney(invoice.outstanding_minor,invoice.currency_code);const state=document.createElement("span");state.className="supplier-order-state";state.textContent=String(invoice.invoice_status).replaceAll("_"," ");card.append(title,meta,state);if(invoice.review_note){const note=document.createElement("small");note.textContent="Rewario note: "+invoice.review_note;card.append(note);}invoices.append(card);}
 if(!invoices.children.length)invoices.textContent="No invoices have been submitted for this supplier account.";
 const payments=document.querySelector("#supplier-payments-list");payments.replaceChildren();
 for(const payment of data.payments||[]){const card=document.createElement("article");card.className="supplier-list-card";const title=document.createElement("strong");title.textContent=payment.payment_reference;const meta=document.createElement("small");meta.textContent=payment.currency_code+" · "+supplierFinanceMoney(payment.amount_minor,payment.currency_code)+" · "+payment.payment_method.replaceAll("_"," ")+" · "+payment.external_reference+" · "+orderDate(payment.paid_at);card.append(title,meta);payments.append(card);}
 if(!payments.children.length)payments.textContent="No supplier settlement payments have been recorded.";
 const canSubmit=data.canSubmit===true;for(const control of document.querySelector("#supplier-invoice-form").elements)control.disabled=!canSubmit;
}
async function loadSupplierFinance(){
 const state=document.querySelector("#supplier-finance-status"),refresh=document.querySelector("#supplier-finance-refresh");if(!state||!activeSupplierId)return;
 if(refresh)refresh.disabled=true;state.textContent="Loading invoices and settlement history…";
 try{const data=await api("/functions/v1/supplier-finance?supplierId="+encodeURIComponent(activeSupplierId));renderSupplierFinance(data);state.textContent="Invoice and settlement records are up to date.";}
 catch(error){state.textContent=error instanceof Error?error.message:"Supplier finance records could not be loaded.";}
 finally{if(refresh)refresh.disabled=false;}
}
document.querySelector("#supplier-invoice-order").addEventListener("change",event=>{const option=event.currentTarget.selectedOptions[0];if(option?.dataset.currency)document.querySelector("#supplier-invoice-currency").value=option.dataset.currency;});
document.querySelector("#supplier-invoice-form").addEventListener("submit",async event=>{
 event.preventDefault();const form=event.currentTarget,button=form.querySelector('button[type="submit"]');let submittedInvoice=false;
 try{const orderId=document.querySelector("#supplier-invoice-order").value,order=supplierFinanceOrders.find(x=>x.id===orderId);if(!order)throw new Error("Choose a Rewario purchase order.");
 const date=document.querySelector("#supplier-invoice-date").value,due=document.querySelector("#supplier-invoice-due-date").value;
 const invoicePdf=document.querySelector("#supplier-invoice-pdf").files?.[0];if(!invoicePdf)throw new Error("Attach the supporting supplier invoice PDF before submitting.");
 const total=toMinorUnits(document.querySelector("#supplier-invoice-total").value,order.currency_code);
 if(document.querySelector("#supplier-invoice-currency").value!==order.currency_code)throw new Error("Invoice currency must match the purchase order.");
 if(total>Number(order.total_cost_minor))throw new Error("Invoice total cannot exceed the purchase-order total.");
 button.disabled=true;message(document.querySelector("#supplier-finance-status"),"Submitting invoice securely…");
 const payload={action:"submit_invoice",order_id:orderId,invoice_number:document.querySelector("#supplier-invoice-number").value.trim(),invoice_date:date,due_date:due||null,currency_code:order.currency_code,total_minor:total,note:document.querySelector("#supplier-invoice-note").value.trim()||null,idempotency_key:crypto.randomUUID()};
 const data=await api("/functions/v1/supplier-finance?supplierId="+encodeURIComponent(activeSupplierId),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});
 submittedInvoice=true;
 await uploadSupplierInvoicePdf(data.invoice_id,invoicePdf,button);
 form.reset();message(document.querySelector("#supplier-finance-status"),"Invoice "+data.invoice_reference+" and its supporting PDF were submitted for Rewario review.");await loadSupplierFinance();
 }catch(error){
  if(submittedInvoice){await loadSupplierFinance();message(document.querySelector("#supplier-finance-status"),"Invoice was created, but its PDF upload did not complete. Use Upload PDF on the invoice below to retry. "+(error instanceof Error?error.message:""));}
  else message(document.querySelector("#supplier-finance-status"),error instanceof Error?error.message:"Invoice submission failed.");
 }
 finally{button.disabled=!activeCapabilities.managePrices;}
});
document.querySelector("#supplier-finance-refresh")?.addEventListener("click",loadSupplierFinance);
