import { getRuntimeConfig } from "../js/config.js";
import { getSupabaseClient } from "../js/supabase.js";
import { signOut } from "../js/auth.js";
const config=getRuntimeConfig(),supabase=getSupabaseClient();
const status=document.querySelector("#supplier-status"),authPanel=document.querySelector("#supplier-auth"),workspace=document.querySelector("#supplier-workspace"),select=document.querySelector("#supplier-select");
const teamPanel=document.querySelector("#supplier-team"),membersBox=document.querySelector("#supplier-members"),invitesBox=document.querySelector("#supplier-invitations");
let activeSupplierId="",teamBusy=false,activeCapabilities={dispatch:false};
async function getToken(){const {data,error}=await supabase.auth.getSession();if(error||!data?.session?.access_token)throw new Error("Your secure session has expired. Sign in again.");return data.session.access_token;}
function message(node,text){node.textContent=text;}
async function api(path,options={}){const response=await fetch(new URL(path,config.supabaseUrl),{...options,headers:{Authorization:"Bearer "+await getToken(),Accept:"application/json",...(options.headers||{})},cache:"no-store",credentials:"omit",redirect:"error"});let payload;try{payload=await response.json();}catch{throw new Error("The supplier service returned an unreadable response.");}if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"Supplier request failed.");return payload.data;}
async function loadAccounts(){const data=await api("/functions/v1/supplier-portal-access");select.replaceChildren();for(const membership of data.memberships||[]){const supplier=(data.suppliers||[]).find(x=>x.id===membership.supplier_id);if(!supplier)continue;const option=document.createElement("option");option.value=supplier.id;option.textContent=supplier.trading_name||supplier.legal_business_name;select.append(option);}if(!select.options.length){status.textContent="No active supplier portal membership is linked to this account. A supplier invitation is required.";workspace.hidden=true;return;}activeSupplierId=select.value;await loadSupplier();}
async function loadSupplier(){status.textContent="Loading your supplier workspace…";try{const data=await api("/functions/v1/supplier-portal-access?supplierId="+encodeURIComponent(activeSupplierId));const s=data.supplier,m=data.membership;document.querySelector("#supplier-name").textContent=s.trading_name||s.legal_business_name;document.querySelector("#supplier-reference").textContent=s.supplier_reference;document.querySelector("#supplier-role").textContent="Your access role: "+String(m.member_role).replaceAll("_"," ");document.querySelector("#supplier-state").textContent=s.supplier_status;document.querySelector("#supplier-verification").textContent=s.verification_status;document.querySelector("#supplier-agreement").textContent=s.agreement_status;teamPanel.hidden=data.capabilities?.manageTeam!==true;activeCapabilities={dispatch:data.membership?.member_role==="owner"||data.membership?.member_role==="manager"||data.membership?.can_manage_inventory===true};workspace.hidden=false;status.textContent="Supplier workspace loaded. Your access is limited to this supplier account.";await loadProcurementOrders();if(!teamPanel.hidden)await loadTeam();}catch(e){status.textContent=e instanceof Error?e.message:"Supplier workspace could not be loaded.";}}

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
async function loadTeam(){if(teamBusy||!activeSupplierId)return;teamBusy=true;try{const data=await api("/functions/v1/admin-supplier-memberships?supplierId="+encodeURIComponent(activeSupplierId));membersBox.replaceChildren();invitesBox.replaceChildren();for(const m of data.memberships||[]){const article=document.createElement("article"),info=document.createElement("div"),name=document.createElement("strong"),meta=document.createElement("small");name.textContent=m.member_email||m.user_id;meta.textContent=String(m.member_role).replaceAll("_"," ")+" · "+m.membership_status;info.append(name,meta);article.append(info);membersBox.append(article);}for(const invite of data.invitations||[]){const article=document.createElement("article"),info=document.createElement("div"),name=document.createElement("strong"),meta=document.createElement("small");name.textContent=invite.target_email;meta.textContent=invite.invitation_reference+" · "+invite.member_role+" · "+invite.invitation_status;info.append(name,meta);article.append(info);if(invite.invitation_status==="pending"&&data.capabilities?.revoke){const button=document.createElement("button");button.type="button";button.textContent="Revoke";button.addEventListener("click",()=>revokeInvite(invite.id,button));article.append(button);}invitesBox.append(article);}if(!membersBox.children.length){const p=document.createElement("p");p.textContent="No active team members are listed.";membersBox.append(p);}if(!invitesBox.children.length){const p=document.createElement("p");p.textContent="No invitations recorded.";invitesBox.append(p);}}catch(e){message(document.querySelector("#invite-status"),e instanceof Error?e.message:"Team records unavailable.");}finally{teamBusy=false;}}
async function revokeInvite(invitationId,button){button.disabled=true;try{await api("/functions/v1/admin-supplier-memberships",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"revoke_invitation",invitationId})});message(document.querySelector("#invite-status"),"Invitation revoked.");await loadTeam();}catch(e){message(document.querySelector("#invite-status"),e instanceof Error?e.message:"Invitation could not be revoked.");button.disabled=false;}}
document.querySelector("#supplier-invite-form").addEventListener("submit",async event=>{event.preventDefault();const submit=event.currentTarget.querySelector('button[type="submit"]'),email=document.querySelector("#invite-email").value.trim().toLowerCase(),role=document.querySelector("#invite-role").value;submit.disabled=true;message(document.querySelector("#invite-status"),"Creating secure invitation…");try{const data=await api("/functions/v1/admin-supplier-memberships",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"create_invitation",supplierId:activeSupplierId,email,role,canManageProducts:document.querySelector("#invite-products").checked,canManageInventory:document.querySelector("#invite-inventory").checked,canManagePrices:document.querySelector("#invite-prices").checked,canManageStaff:document.querySelector("#invite-staff").checked})});document.querySelector("#invite-token").value=data.invitationToken;document.querySelector("#invite-token-panel").hidden=false;document.querySelector("#supplier-invite-form").reset();message(document.querySelector("#invite-status"),data.delivery);await loadTeam();}catch(e){message(document.querySelector("#invite-status"),e instanceof Error?e.message:"Invitation could not be created.");}finally{submit.disabled=false;}});
document.querySelector("#team-refresh").addEventListener("click",loadTeam);
document.querySelector("#supplier-orders-refresh").addEventListener("click",loadProcurementOrders);
document.querySelector("#invite-copy").addEventListener("click",async()=>{const token=document.querySelector("#invite-token").value;try{await navigator.clipboard.writeText(token);message(document.querySelector("#invite-status"),"Invitation token copied. Send it only to the intended recipient.");}catch{document.querySelector("#invite-token").focus();document.querySelector("#invite-token").select();message(document.querySelector("#invite-status"),"Select and copy the invitation token manually.");}});
document.querySelector("#invite-token-close").addEventListener("click",()=>{document.querySelector("#invite-token").value="";document.querySelector("#invite-token-panel").hidden=true;});
select.addEventListener("change",async()=>{activeSupplierId=select.value;await loadSupplier();});
document.querySelector("#supplier-signout").addEventListener("click",async()=>{await signOut();globalThis.location.replace("/auth/login.html");});
async function start(){const {data,error}=await supabase.auth.getSession();if(error||!data?.session?.user){authPanel.hidden=false;status.textContent="Sign in with your verified Rewario account to continue.";return;}document.querySelector("#supplier-signout").hidden=false;try{await loadAccounts();}catch(e){status.textContent=e instanceof Error?e.message:"Supplier access could not be verified.";}}
await start();
