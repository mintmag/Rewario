import { getRuntimeConfig } from "/js/config.js";
import { getSupabaseClient } from "/js/supabase.js";

const config=getRuntimeConfig(),client=getSupabaseClient();
const status=document.querySelector("#merchant-status"),identity=document.querySelector("#merchant-identity");
const invitationPanel=document.querySelector("#merchant-invitation-panel"),invitationForm=document.querySelector("#merchant-invitation-form");
const workspace=document.querySelector("#merchant-workspace"),accountSelect=document.querySelector("#merchant-account-select");
const storeRows=document.querySelector("#merchant-store-rows"),listingRows=document.querySelector("#merchant-listing-rows");
const storeForm=document.querySelector("#merchant-store-form"),listingForm=document.querySelector("#merchant-listing-form");
const stateSelect=document.querySelector("#store-state"),citySelect=document.querySelector("#store-city");
let token="",memberships=[],merchantId="",workspaceData=null,submissionOptions=null;

function announce(message,error=false){status.textContent=message;status.dataset.kind=error?"error":"info";}
function el(tag,text,cls){const item=document.createElement(tag);if(text!==undefined)item.textContent=text;if(cls)item.className=cls;return item;}
function uuid(){return crypto.randomUUID();}
async function request(path,{method="GET",body,idem=false}={}){
 const url=new URL("/functions/v1/"+path,config.supabaseUrl);
 if(method==="GET"&&body)for(const [k,v] of Object.entries(body))url.searchParams.set(k,String(v));
 const headers={Authorization:"Bearer "+token,Accept:"application/json"};
 if(body&&method!=="GET")headers["Content-Type"]="application/json";
 if(idem)headers["Idempotency-Key"]=uuid();
 const response=await fetch(url.href,{method,headers,...(body&&method!=="GET"?{body:JSON.stringify(body)}:{}),cache:"no-store",credentials:"omit",redirect:"error"});
 let payload;try{payload=await response.json()}catch{throw new Error("The merchant service returned an unreadable response.");}
 if(!response.ok||payload?.success!==true)throw new Error(payload?.message||"The request could not be completed.");
 return payload.data;
}
function renderRows(root,items,empty,render,colSpan=5){
 root.replaceChildren();if(!items.length){const tr=el("tr");const td=el("td",empty);td.colSpan=colSpan;tr.append(td);root.append(tr);return;}
 for(const item of items)root.append(render(item));
}
function statusCell(value){const td=el("td"),pill=el("span",String(value||"unknown").replaceAll("_"," "),"merchant-state");pill.dataset.state=value||"unknown";td.append(pill);return td;}
async function loadAccounts(){
 const data=await request("merchant-portal-access");memberships=data.memberships||[];
 accountSelect.replaceChildren();
 for(const m of memberships){const option=new Option((data.merchants||[]).find(x=>x.id===m.merchant_id)?.public_display_name||m.merchant_id,m.merchant_id);accountSelect.add(option);}
 invitationPanel.hidden=memberships.length>0;
 if(memberships.length){merchantId=memberships[0].merchant_id;accountSelect.value=merchantId;await loadWorkspace();}
 else announce("No active merchant account is linked to this sign-in. Accept an invitation to continue.");
}
async function loadCreditRedemptions(){
 const panel=document.querySelector("#merchant-credit-redemption-panel");
 const host=document.querySelector("#merchant-credit-redemption-orders");
 const message=document.querySelector("#merchant-credit-redemption-status");
 if(!panel||!merchantId)return;
 panel.hidden=!["merchant_owner","merchant_admin","store_manager","viewer"].includes(String(workspaceData?.membership?.member_role));
 if(panel.hidden)return;
 message.textContent="Loading recipient voucher redemptions…";host.replaceChildren();
 try{
  const data=await request("merchant-gift-credit-redemption-orders",{body:{merchantId}});
  const orders=data.orders||[];
  if(!orders.length){host.append(el("p","No Rewario Credits product redemptions are waiting for this merchant account.","merchant-muted"));message.textContent="Your redemption queue is clear.";return;}
  for(const order of orders){
   const card=el("article",undefined,"merchant-credit-redemption-card");
   const head=el("div",undefined,"merchant-credit-redemption-card__head");
   const name=el("strong",order.product_name_snapshot||"Rewario Credits redemption");
   const state=el("span",String(order.status).replaceAll("_"," "),"merchant-state");state.dataset.state=order.status;
   head.append(name,state);
   const details=el("p",[
    order.store_name_snapshot,
    order.store_address_snapshot,
    order.currency_code+" "+(Number(order.amount_minor)/100).toLocaleString("en-NG",{minimumFractionDigits:2}),
    "Voucher order "+String(order.id).slice(0,8).toUpperCase(),
    "Submitted "+new Date(order.created_at).toLocaleString("en-NG")
   ].filter(Boolean).join(" · "));
   card.append(head,details);
   if(order.merchant_response_note)card.append(el("p","Merchant note: "+order.merchant_response_note,"merchant-muted"));
   const actions=el("div",undefined,"merchant-credit-redemption-actions");
   const add=(label,action)=>{
    const button=el("button",label,"admin-button admin-button--secondary");button.type="button";
    button.addEventListener("click",async()=>{
     let note="",collectionCode="";
     if(action==="decline"){note=globalThis.prompt("Enter the reason this store cannot fulfil the voucher:")?.trim()||"";if(note.length<5){message.textContent="A clear decline reason of at least five characters is required.";return;}}
     if(action==="collect"){collectionCode=globalThis.prompt("Enter the recipient's eight-digit one-time collection code:")?.trim()||"";if(!/^\\d{8}$/.test(collectionCode)){message.textContent="Enter the eight-digit code shown by the recipient.";return;}}
     button.disabled=true;message.textContent="Updating the redemption securely…";
     try{
      await request("merchant-gift-credit-redemption-orders",{method:"POST",body:{merchantId,orderId:order.id,action,note,collectionCode}});
      message.textContent=action==="collect"?"Collection verified. The reserved Rewario Credits have now been debited.":"The voucher redemption order has been updated.";
      await loadCreditRedemptions();
     }catch(error){message.textContent=error.message||"The redemption action could not be completed.";button.disabled=false;}
    });
    actions.append(button);
   };
   if(data.can_process){
    if(order.status==="awaiting_merchant_confirmation"){add("Accept voucher","accept");add("Decline","decline");}
    else if(order.status==="confirmed")add("Mark ready for collection","mark_ready");
    else if(order.status==="ready_for_collection")add("Verify code and complete collection","collect");
   }
   if(actions.childElementCount)card.append(actions);
   host.append(card);
  }
  message.textContent="Showing "+orders.length+" merchant-scoped Rewario Credits redemption order(s). No recipient wallet balance or private gift credentials are exposed.";
 }catch(error){message.textContent=error.message||"The voucher redemption queue could not be loaded.";}
}
document.querySelector("#merchant-credit-redemption-refresh")?.addEventListener("click",()=>void loadCreditRedemptions());

async function loadWorkspace(){
 merchantId=accountSelect.value;if(!merchantId)return;
 announce("Loading your merchant workspace…");workspace.hidden=true;
 const [data,options]=await Promise.all([
  request("merchant-portal-access",{body:{merchantId}}),
  request("merchant-portal-submissions",{body:{merchantId}})
 ]);
 workspaceData=data;submissionOptions=options;
 document.querySelector("#merchant-name").textContent=data.merchant.public_display_name;
 document.querySelector("#merchant-reference").textContent=data.merchant.merchant_reference+" · "+data.membership.member_role.replaceAll("_"," ");
 const summary=document.querySelector("#merchant-summary");summary.replaceChildren();
 for(const [label,value] of [["Verification",data.merchant.verification_status],["Agreement",data.merchant.agreement_status],["Account",data.merchant.merchant_status]])summary.append(el("span",label+": "+String(value).replaceAll("_"," ")));
 document.querySelector("#merchant-store-count").textContent=String(data.stores.length);
 document.querySelector("#merchant-listing-count").textContent=String(data.listings.length);
 const cityMap=new Map(data.cities.map(x=>[x.id,x.name]));
 renderRows(storeRows,data.stores,"No stores have been submitted yet.",store=>{
  const tr=el("tr");const name=el("td",store.store_name);name.append(el("small"," "+store.store_reference));
  const actions=el("td");
  if(workspaceData.capabilities.manageStores){const button=el("button","Edit","admin-button admin-button--secondary");button.type="button";button.addEventListener("click",()=>void beginStoreEdit(store));actions.append(button);}
  tr.append(name,el("td",cityMap.get(store.city_id)||"Location pending"),statusCell(store.store_status),actions);return tr;
 },4);
 const storeMap=new Map(data.stores.map(x=>[x.id,x.store_name])),productMap=new Map(data.products.map(x=>[x.id,x.product_name]));
 renderRows(listingRows,data.listings,"No product listings have been submitted yet.",listing=>{
  const tr=el("tr");const actions=el("td");
  if(workspaceData.capabilities.editCatalogue){const button=el("button","Edit","admin-button admin-button--secondary");button.type="button";button.addEventListener("click",()=>beginListingEdit(listing));actions.append(button);}
  tr.append(el("td",productMap.get(listing.product_id)||"Product"),el("td",storeMap.get(listing.store_id)||"Store"),el("td",new Intl.NumberFormat("en-NG",{style:"currency",currency:listing.currency_code||"NGN"}).format(Number(listing.retail_price_minor)/100)),el("td",String(listing.availability_status).replaceAll("_"," ")),statusCell(listing.listing_status),actions);return tr;
 });
 storeForm.hidden=!data.capabilities.manageStores;listingForm.hidden=!data.capabilities.editCatalogue;
 await loadSubmissionOptions();
 await loadCreditRedemptions();
 workspace.hidden=false;announce("Your merchant workspace is ready.");
}
async function loadSubmissionOptions(){
 const states=submissionOptions.states||[];stateSelect.replaceChildren(new Option("Choose state",""));
 for(const s of states)stateSelect.add(new Option(s.name,s.id));
 citySelect.replaceChildren(new Option("Choose city",""));citySelect.disabled=true;
 const storeChoice=document.querySelector("#listing-store");storeChoice.replaceChildren();
 for(const s of workspaceData.stores)storeChoice.add(new Option(s.store_name,s.id));
 const productChoice=document.querySelector("#listing-product");productChoice.replaceChildren();
 for(const p of submissionOptions.products||[])productChoice.add(new Option(p.product_name,p.id));
}
function clearStoreEdit(){
 document.querySelector("#store-edit-id").value="";document.querySelector("#store-edit-updated").value="";
 document.querySelector("#store-form-title").textContent="Submit a new store";
 storeForm.querySelector('button[type="submit"]').textContent="Submit store for review";
 document.querySelector("#store-cancel-edit").hidden=true;
}
async function beginStoreEdit(store){
 document.querySelector("#store-edit-id").value=store.id;document.querySelector("#store-edit-updated").value=store.updated_at;
 document.querySelector("#store-form-title").textContent="Update store details";
 document.querySelector("#store-reference").value=store.store_reference;
 document.querySelector("#store-name").value=store.store_name;
 document.querySelector("#store-address").value=store.address_line_1;
 document.querySelector("#store-phone").value=store.public_phone||"";
 storeForm.querySelector('button[type="submit"]').textContent="Submit store changes";
 document.querySelector("#store-cancel-edit").hidden=false;
 const city=workspaceData.cities.find(item=>item.id===store.city_id);
 if(city){
  stateSelect.value=city.state_id;
  const options=await request("merchant-portal-submissions",{body:{merchantId,stateId:city.state_id}});
  citySelect.replaceChildren(new Option("Choose city",""));
  for(const item of options.cities||[])citySelect.add(new Option(item.name,item.id));
  citySelect.disabled=false;citySelect.value=city.id;
 }
 storeForm.scrollIntoView({behavior:"smooth",block:"center"});
}
function clearListingEdit(){
 document.querySelector("#listing-edit-id").value="";document.querySelector("#listing-edit-updated").value="";
 document.querySelector("#listing-form-title").textContent="Submit a product listing";
 listingForm.querySelector('button[type="submit"]').textContent="Submit listing for review";
 document.querySelector("#listing-cancel-edit").hidden=true;
}
function beginListingEdit(listing){
 document.querySelector("#listing-edit-id").value=listing.id;document.querySelector("#listing-edit-updated").value=listing.updated_at;
 document.querySelector("#listing-form-title").textContent="Update product listing";
 document.querySelector("#listing-store").value=listing.store_id;
 document.querySelector("#listing-product").value=listing.product_id;
 document.querySelector("#listing-price").value=(Number(listing.retail_price_minor)/100).toFixed(2);
 document.querySelector("#listing-availability").value=listing.availability_status;
 for(const input of listingForm.querySelectorAll('input[name="fulfilment"]'))input.checked=(listing.fulfilment_modes||[]).includes(input.value);
 document.querySelector("#listing-gift").checked=listing.gift_order_supported===true;
 listingForm.querySelector('button[type="submit"]').textContent="Submit listing changes";
 document.querySelector("#listing-cancel-edit").hidden=false;
 listingForm.scrollIntoView({behavior:"smooth",block:"center"});
}
document.querySelector("#store-cancel-edit").addEventListener("click",()=>{storeForm.reset();clearStoreEdit();});
document.querySelector("#listing-cancel-edit").addEventListener("click",()=>{listingForm.reset();clearListingEdit();});
stateSelect.addEventListener("change",async()=>{
 citySelect.disabled=true;citySelect.replaceChildren(new Option("Loading cities…",""));
 try{const data=await request("merchant-portal-submissions",{body:{merchantId,stateId:stateSelect.value}});citySelect.replaceChildren(new Option("Choose city",""));for(const c of data.cities||[])citySelect.add(new Option(c.name,c.id));citySelect.disabled=false;}
 catch(e){citySelect.replaceChildren(new Option("Cities unavailable",""));announce(e.message,true);}
});
storeForm.addEventListener("submit",async event=>{
 event.preventDefault();const button=storeForm.querySelector('button[type="submit"]');button.disabled=true;
 try{
  const editId=document.querySelector("#store-edit-id").value;
  const body=editId
   ? {action:"store_update",merchantId,storeId:editId,expectedUpdatedAt:document.querySelector("#store-edit-updated").value,storeName:document.querySelector("#store-name").value,addressLine1:document.querySelector("#store-address").value,cityId:citySelect.value,publicPhone:document.querySelector("#store-phone").value||null}
   : {action:"store_create",merchantId,storeReference:document.querySelector("#store-reference").value,storeName:document.querySelector("#store-name").value,addressLine1:document.querySelector("#store-address").value,cityId:citySelect.value,publicPhone:document.querySelector("#store-phone").value||null};
  await request("merchant-portal-submissions",{method:"POST",idem:!editId,body});
  storeForm.reset();clearStoreEdit();await loadWorkspace();announce(editId?"Your store changes have been submitted for review.":"Your store details have been submitted for review.");
 }catch(e){announce(e.message,true);}finally{button.disabled=false;}
});
listingForm.addEventListener("submit",async event=>{
 event.preventDefault();const button=listingForm.querySelector('button[type="submit"]');button.disabled=true;
 try{
  const modes=[...listingForm.querySelectorAll('input[name="fulfilment"]:checked')].map(x=>x.value);
  const price=Number(document.querySelector("#listing-price").value);
  if(!Number.isFinite(price)||price<=0||price>90071992547409.91)throw new Error("Enter a valid retail price.");
  const editId=document.querySelector("#listing-edit-id").value;
  const body=editId
   ? {action:"listing_update",merchantId,listingId:editId,expectedUpdatedAt:document.querySelector("#listing-edit-updated").value,retailPriceMinor:Math.round(price*100),availabilityStatus:document.querySelector("#listing-availability").value,fulfilmentModes:modes,giftOrderSupported:document.querySelector("#listing-gift").checked}
   : {action:"listing_create",merchantId,storeId:document.querySelector("#listing-store").value,productId:document.querySelector("#listing-product").value,retailPriceMinor:Math.round(price*100),availabilityStatus:document.querySelector("#listing-availability").value,fulfilmentModes:modes,giftOrderSupported:document.querySelector("#listing-gift").checked};
  await request("merchant-portal-submissions",{method:"POST",idem:!editId,body});
  listingForm.reset();clearListingEdit();await loadWorkspace();announce(editId?"Your listing changes have been submitted for review.":"Your product listing has been submitted for review.");
 }catch(e){announce(e.message,true);}finally{button.disabled=false;}
});
invitationForm.addEventListener("submit",async event=>{
 event.preventDefault();const button=invitationForm.querySelector('button[type="submit"]');button.disabled=true;
 try{await request("merchant-portal-access",{method:"POST",body:{invitationToken:document.querySelector("#merchant-invitation-token").value.trim()}});invitationForm.reset();await loadAccounts();announce("Your merchant invitation has been accepted.");}
 catch(e){announce(e.message,true);}finally{button.disabled=false;}
});
accountSelect.addEventListener("change",()=>void loadWorkspace().catch(e=>announce(e.message,true)));
document.querySelector("#merchant-sign-out").addEventListener("click",async()=>{const button=document.querySelector("#merchant-sign-out");button.disabled=true;try{await client.auth.signOut();globalThis.location.assign("/auth/login.html");}catch{announce("Sign out could not be confirmed.",true);button.disabled=false;}});
try{
 const {data,error}=await client.auth.getUser();if(error||!data?.user)globalThis.location.replace("/auth/login.html?returnTo=%2Fmerchant%2F");
 else{identity.textContent=data.user.email||"Merchant account";document.querySelector("#merchant-sign-out").hidden=false;const session=await client.auth.getSession();token=session.data?.session?.access_token||"";if(!token)throw new Error("Your session has expired. Sign in again.");await loadAccounts();}
}catch(e){announce(e.message||"Your merchant workspace could not be opened.",true);}
