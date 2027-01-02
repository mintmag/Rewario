import { getRuntimeConfig } from "../js/config.js";
import { getSupabaseClient } from "../js/supabase.js";
import { signOut } from "../js/auth.js";
const config=getRuntimeConfig(),supabase=getSupabaseClient();
const status=document.querySelector("#supplier-status"),authPanel=document.querySelector("#supplier-auth"),workspace=document.querySelector("#supplier-workspace"),select=document.querySelector("#supplier-select");
const teamPanel=document.querySelector("#supplier-team"),membersBox=document.querySelector("#supplier-members"),invitesBox=document.querySelector("#supplier-invitations");
let activeSupplierId="",teamBusy=false;
async function getToken(){const {data,error}=await supabase.auth.getSession();if(error||!data?.session?.access_token)throw new Error("Your secure session has expired. Sign in again.");return data.session.access_token;}
function message(node,text){node.textContent=text;}
async function api(path,options={}){const response=await fetch(new URL(path,config.supabaseUrl),{...options,headers:{Authorization:"Bearer "+await getToken(),Accept:"application/json",...(options.headers||{})},cache:"no-store",credentials:"omit",redirect:"error"});let payload;try{payload=await response.json();}catch{throw new Error("The supplier service returned an unreadable response.");}if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"Supplier request failed.");return payload.data;}
async function loadAccounts(){const data=await api("/functions/v1/supplier-portal-access");select.replaceChildren();for(const membership of data.memberships||[]){const supplier=(data.suppliers||[]).find(x=>x.id===membership.supplier_id);if(!supplier)continue;const option=document.createElement("option");option.value=supplier.id;option.textContent=supplier.trading_name||supplier.legal_business_name;select.append(option);}if(!select.options.length){status.textContent="No active supplier portal membership is linked to this account. A supplier invitation is required.";workspace.hidden=true;return;}activeSupplierId=select.value;await loadSupplier();}
async function loadSupplier(){status.textContent="Loading your supplier workspace…";try{const data=await api("/functions/v1/supplier-portal-access?supplierId="+encodeURIComponent(activeSupplierId));const s=data.supplier,m=data.membership;document.querySelector("#supplier-name").textContent=s.trading_name||s.legal_business_name;document.querySelector("#supplier-reference").textContent=s.supplier_reference;document.querySelector("#supplier-role").textContent="Your access role: "+String(m.member_role).replaceAll("_"," ");document.querySelector("#supplier-state").textContent=s.supplier_status;document.querySelector("#supplier-verification").textContent=s.verification_status;document.querySelector("#supplier-agreement").textContent=s.agreement_status;teamPanel.hidden=data.capabilities?.manageTeam!==true;workspace.hidden=false;status.textContent="Supplier workspace loaded. Your access is limited to this supplier account.";await loadProcurementOrders();if(!teamPanel.hidden)await loadTeam();}catch(e){status.textContent=e instanceof Error?e.message:"Supplier workspace could not be loaded.";}}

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
function renderPurchaseOrders(orders,canSubmitInvoices=false,invoices=[]){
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
    const orderInvoices=invoices.filter(invoice=>invoice.procurementOrderId===order.id);
    if(orderInvoices.length){
      const history=document.createElement("div");history.className="supplier-invoice-history";
      const historyTitle=document.createElement("strong");historyTitle.textContent="Submitted invoices";history.append(historyTitle);
      for(const invoice of orderInvoices){
        const row=document.createElement("div");row.className="supplier-invoice-history-row";
        const detail=document.createElement("span");detail.textContent=invoice.invoiceNumber+" · "+invoice.invoiceDate+" · "+formatMoneyMinor(invoice.amountMinor,invoice.currency);
        const state=document.createElement("span");state.className="supplier-invoice-state";state.dataset.state=invoice.status;state.textContent=String(invoice.status).replaceAll("_"," ");
        row.append(detail,state);history.append(row);
      }
      card.append(history);
    }
    if(canSubmitInvoices&&["submitted","acknowledged","confirmed","partially_shipped","shipped","partially_received","received"].includes(order.status)){
      const invoiceForm=document.createElement("form");invoiceForm.className="supplier-invoice-upload";
      const formHeading=document.createElement("h3");formHeading.textContent="Submit invoice to Rewario";
      const numberLabel=document.createElement("label");numberLabel.textContent="Invoice number";
      const numberInput=document.createElement("input");numberInput.name="invoiceNumber";numberInput.maxLength=100;numberInput.required=true;numberLabel.append(numberInput);
      const dateLabel=document.createElement("label");dateLabel.textContent="Invoice date";
      const dateInput=document.createElement("input");dateInput.name="invoiceDate";dateInput.type="date";dateInput.required=true;dateLabel.append(dateInput);
      const amountLabel=document.createElement("label");amountLabel.textContent="Invoice total ("+order.currency+")";
      const amountInput=document.createElement("input");amountInput.name="amount";amountInput.type="number";amountInput.min="0.01";amountInput.max="9999999999999.99";amountInput.step="0.01";amountInput.inputMode="decimal";amountInput.required=true;amountLabel.append(amountInput);
      const fileLabel=document.createElement("label");fileLabel.textContent="Invoice PDF (maximum 10 MB)";
      const fileInput=document.createElement("input");fileInput.name="invoicePdf";fileInput.type="file";fileInput.accept="application/pdf,.pdf";fileInput.required=true;fileLabel.append(fileInput);
      const submit=document.createElement("button");submit.type="submit";submit.textContent="Submit invoice securely";
      invoiceForm.append(formHeading,numberLabel,dateLabel,amountLabel,fileLabel,submit);
      invoiceForm.addEventListener("submit",event=>{event.preventDefault();submitSupplierInvoice(order,invoiceForm);});
      card.append(invoiceForm);
    }
    list.append(card);
  }
}
async function submitSupplierInvoice(order,form){
  const file=form.elements.invoicePdf.files?.[0];
  const invoiceNumber=form.elements.invoiceNumber.value.trim();
  const invoiceDate=form.elements.invoiceDate.value;
  const amount=form.elements.amount.value.trim();
  const status=document.querySelector("#supplier-orders-status");
  const submit=form.querySelector('button[type="submit"]');
  if(!file||file.size<1||file.size>10*1024*1024||!(file.type==="application/pdf"||(!file.type&&file.name.toLowerCase().endsWith(".pdf")))){
    status.textContent="Choose a valid PDF no larger than 10 MB.";return;
  }
  let minor;
  try{
    const match=/^(\d{1,13})(?:\.(\d{1,2}))?$/.exec(amount);
    if(!match)throw new Error();
    minor=(BigInt(match[1])*100n+BigInt((match[2]||"").padEnd(2,"0")||"0")).toString();
    if(minor==="0"||minor.length>15)throw new Error();
  }catch{status.textContent="Enter a positive invoice amount with no more than two decimal places.";return;}
  const fingerprint=JSON.stringify({supplierId:activeSupplierId,orderId:order.id,invoiceNumber,invoiceDate,currency:order.currency,minor,fileName:file.name,size:file.size,lastModified:file.lastModified});
  if(form.dataset.fingerprint!==fingerprint){form.dataset.fingerprint=fingerprint;form.dataset.idempotencyKey=crypto.randomUUID();}
  submit.disabled=true;status.textContent="Checking and securely submitting your invoice PDF…";
  try{
    const response=await fetch(new URL("/functions/v1/supplier-invoice-documents",config.supabaseUrl),{
      method:"POST",
      headers:{
        Authorization:"Bearer "+await getToken(),Accept:"application/json","Content-Type":"application/pdf",
        "X-Supplier-Id":activeSupplierId,"X-Procurement-Order-Id":order.id,
        "X-Invoice-Number":invoiceNumber,"X-Invoice-Date":invoiceDate,
        "X-Invoice-Currency":order.currency,"X-Invoice-Amount-Minor":minor,
        "X-File-Name":encodeURIComponent(file.name),"Idempotency-Key":form.dataset.idempotencyKey
      },
      body:file,cache:"no-store",credentials:"omit",redirect:"error"
    });
    let payload;try{payload=await response.json();}catch{throw new Error("The invoice service returned an unreadable response.");}
    if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"Invoice submission failed.");
    form.reset();form.dataset.fingerprint="";form.dataset.idempotencyKey="";
    status.textContent="Invoice submitted securely. Rewario's finance team must independently verify it before approval.";
    await loadProcurementOrders();
  }catch(error){if(error instanceof Error&&error.message.toLowerCase().includes("upload session has expired")){form.dataset.fingerprint="";form.dataset.idempotencyKey="";}status.textContent=error instanceof Error?error.message:"Invoice submission failed. Retry with the same details and file.";}
  finally{submit.disabled=false;}
}
async function loadProcurementOrders(){
  const state=document.querySelector("#supplier-orders-status"),list=document.querySelector("#supplier-orders-list"),button=document.querySelector("#supplier-orders-refresh");
  if(!state||!list||!activeSupplierId)return;
  if(button)button.disabled=true;
  state.textContent="Loading purchase orders…";
  try{
    const data=await api("/functions/v1/supplier-procurement-orders?supplierId="+encodeURIComponent(activeSupplierId));
    let invoices=[];
    if(data.capabilities?.submitInvoices===true){
      try{
        const invoiceData=await api("/functions/v1/supplier-invoice-documents?supplierId="+encodeURIComponent(activeSupplierId));
        invoices=invoiceData.invoices||[];
      }catch{state.textContent="Purchase orders loaded. Invoice status is temporarily unavailable.";}
    }
    renderPurchaseOrders(data.orders||[],data.capabilities?.submitInvoices===true,invoices);
    if(state.textContent!=="Purchase orders loaded. Invoice status is temporarily unavailable.")state.textContent=data.hasMore?"Showing the latest 50 purchase orders.":"Purchase order information is up to date.";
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
