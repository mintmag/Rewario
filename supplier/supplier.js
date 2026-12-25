import { getRuntimeConfig } from "/js/config.js";
import { getSupabaseClient } from "/js/supabase.js";
const config=getRuntimeConfig(),client=getSupabaseClient();
const status=document.querySelector("#supplier-status"),identity=document.querySelector("#supplier-identity");
const invitationPanel=document.querySelector("#supplier-invitation-panel"),invitationForm=document.querySelector("#supplier-invitation-form");
const workspace=document.querySelector("#supplier-workspace"),select=document.querySelector("#supplier-account-select"),rows=document.querySelector("#supplier-order-rows");
let token="",memberships=[];const acknowledgementKeys=new Map();
function announce(message,error=false){status.textContent=message;status.dataset.kind=error?"error":"info";}
function el(tag,text){const item=document.createElement(tag);if(text!==undefined)item.textContent=text;return item;}
async function request(path,{method="GET",body}={}){
 const url=new URL("/functions/v1/"+path,config.supabaseUrl);if(method==="GET"&&body)for(const [k,v]of Object.entries(body))url.searchParams.set(k,String(v));
 const headers={Authorization:"Bearer "+token,Accept:"application/json"};if(body&&method!=="GET")headers["Content-Type"]="application/json";
 const response=await fetch(url.href,{method,headers,...(body&&method!=="GET"?{body:JSON.stringify(body)}:{}),cache:"no-store",credentials:"omit",redirect:"error"});
 let payload;try{payload=await response.json()}catch{throw new Error("The supplier service returned an unreadable response.");}
 if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"The request could not be completed.");return payload.data;
}
async function loadAccounts(){
 const data=await request("supplier-portal-access");memberships=data.memberships||[];select.replaceChildren();
 for(const m of memberships){const supplier=(data.suppliers||[]).find(x=>x.id===m.supplier_id);select.add(new Option(supplier?.trading_name||supplier?.legal_business_name||m.supplier_id,m.supplier_id));}
 invitationPanel.hidden=memberships.length>0;
 if(memberships.length){select.value=memberships[0].supplier_id;await loadWorkspace();}else announce("No active supplier account is linked to this sign-in. Accept an invitation to continue.");
}
async function loadWorkspace(){
 const id=select.value;if(!id)return;announce("Loading your supplier workspace…");workspace.hidden=true;
 const [access,orders]=await Promise.all([request("supplier-portal-access",{body:{supplierId:id}}),request("supplier-procurement-orders",{body:{supplierId:id}})]);
 document.querySelector("#supplier-name").textContent=access.supplier.trading_name||access.supplier.legal_business_name;
 document.querySelector("#supplier-reference").textContent=access.supplier.supplier_reference+" · "+access.membership.member_role.replaceAll("_"," ");
 const summary=document.querySelector("#supplier-summary");summary.replaceChildren();
 for(const [label,value]of [["Verification",access.supplier.verification_status],["Agreement",access.supplier.agreement_status],["Account",access.supplier.supplier_status]]){const item=el("span",label+": "+String(value).replaceAll("_"," "));summary.append(item);}
 rows.replaceChildren();
 if(!orders.orders.length){const tr=el("tr"),td=el("td","There are no purchase orders for this account yet.");td.colSpan=7;tr.append(td);rows.append(tr);}
 for(const order of orders.orders){for(const item of order.items||[]){const tr=el("tr"),orderCell=el("td",order.reference);orderCell.append(el("small",order.status.replaceAll("_"," ")));tr.append(orderCell,el("td",item.productName+(item.variant?" · "+item.variant:"")),el("td",String(item.quantityOrdered)),el("td",String(item.quantityAcknowledged)),el("td",String(item.quantityShipped)),el("td",String(item.status).replaceAll("_"," ")));
 if(order.status==="submitted"&&item===order.items[0]){
  const action=el("td"),button=el("button","Acknowledge order");button.type="button";button.className="admin-button admin-button--secondary";
  button.addEventListener("click",async()=>{
   const reference=globalThis.prompt("Supplier reference (optional):",order.supplierReference||"");
   if(reference===null)return;
   const delivery=globalThis.prompt("Expected delivery date in YYYY-MM-DD (optional):","");
   if(delivery===null)return;
   const dateText=delivery.trim();if(dateText&&!/^\\d{4}-\\d{2}-\\d{2}$/.test(dateText)){announce("Enter the expected delivery date as YYYY-MM-DD.",true);return;}const dateValue=dateText?new Date(dateText+"T12:00:00.000Z"):null;if(dateValue&&Number.isNaN(dateValue.getTime())){announce("Enter a valid expected delivery date.",true);return;}const expectedDeliveryAt=dateValue?dateValue.toISOString():null;
   const key=acknowledgementKeys.get(order.id)||crypto.randomUUID();acknowledgementKeys.set(order.id,key);button.disabled=true;
   try{await request("supplier-procurement-acknowledge",{method:"POST",body:{supplierId:id,orderId:order.id,expectedUpdatedAt:order.updatedAt,idempotencyKey:key,supplierReference:reference.trim()||null,expectedDeliveryAt}});acknowledgementKeys.delete(order.id);announce("Purchase order acknowledged.");await loadWorkspace();}
   catch(e){announce(e.message,true);button.disabled=false;}
  });action.append(button);tr.append(action);
 }else{tr.append(el("td","—"));}
 rows.append(tr);}}
 workspace.hidden=false;announce("Your supplier purchase orders are ready.");
}
invitationForm.addEventListener("submit",async event=>{event.preventDefault();const button=invitationForm.querySelector("button");button.disabled=true;try{await request("supplier-portal-access",{method:"POST",body:{invitationToken:document.querySelector("#supplier-invitation-token").value.trim()}});invitationForm.reset();await loadAccounts();announce("Your supplier invitation has been accepted.");}catch(e){announce(e.message,true);}finally{button.disabled=false;}});
select.addEventListener("change",()=>void loadWorkspace().catch(e=>announce(e.message,true)));
document.querySelector("#supplier-refresh").addEventListener("click",()=>void loadWorkspace().catch(e=>announce(e.message,true)));
document.querySelector("#supplier-sign-out").addEventListener("click",async()=>{const button=document.querySelector("#supplier-sign-out");button.disabled=true;try{await client.auth.signOut();globalThis.location.assign("/auth/login.html");}catch{announce("Sign out could not be confirmed.",true);button.disabled=false;}});
try{const {data,error}=await client.auth.getUser();if(error||!data?.user)globalThis.location.replace("/auth/login.html?returnTo=%2Fsupplier%2F");else{identity.textContent=data.user.email||"Supplier account";document.querySelector("#supplier-sign-out").hidden=false;const session=await client.auth.getSession();token=session.data?.session?.access_token||"";if(!token)throw new Error("Your session has expired. Sign in again.");await loadAccounts();}}catch(e){announce(e.message||"Your supplier workspace could not be opened.",true);}
