import { getRuntimeConfig } from "../../js/config.js";
import { getSupabaseClient } from "../../js/supabase.js";
import { signOut } from "../../js/auth.js";

let config, supabase, designs = [], busy = false;
const $ = (s) => document.querySelector(s);
const statusBox=$("#admin-status"), accessPanel=$("#admin-access-panel"), workspace=$("#envelope-workspace");
function announce(message,kind="info"){statusBox.textContent=message;statusBox.dataset.kind=kind;statusBox.hidden=!message;}
function node(tag,cls,text){const el=document.createElement(tag);if(cls)el.className=cls;if(text!==undefined)el.textContent=text;return el;}
async function token(){const {data,error}=await supabase.auth.getSession();if(error||!data?.session?.access_token)throw Object.assign(new Error("Your session has expired. Sign in again."),{status:401});return data.session.access_token;}
async function request(method="GET",body){const headers={Authorization:"Bearer "+await token(),Accept:"application/json"};let payload;
if(body instanceof FormData)payload=body;else if(body){headers["Content-Type"]="application/json";payload=JSON.stringify(body);}
const response=await fetch(config.supabaseUrl.replace(/\/$/,"")+"/functions/v1/admin-digital-envelope-catalogue",{method,headers,body:payload,cache:"no-store",credentials:"omit",redirect:"error"});
let data;try{data=await response.json();}catch{throw new Error("The secure catalogue service returned an unreadable response.");}
if(!response.ok||data?.success!==true)throw Object.assign(new Error(data?.message||"The catalogue request failed."),{status:response.status});return data.data;}
function fmt(date){if(!date)return "Not recorded";const d=new Date(date);return Number.isFinite(d.getTime())?new Intl.DateTimeFormat("en-NG",{dateStyle:"medium",timeStyle:"short"}).format(d):"Not recorded";}
function render(){
const list=$("#design-list");list.replaceChildren();
if(!designs.length){list.append(node("p","admin-panel envelope-empty","No envelope designs exist yet. Create the first draft when approved artwork is ready."));return;}
for(const d of designs){
const card=node("article","admin-panel envelope-card"), head=node("div","envelope-card__head"), title=node("div"), name=node("h3","",d.design_name), code=node("p","envelope-code",d.design_code+" · v"+d.design_version), state=node("span","admin-state-pill",d.publication_status==="published"?"Published":d.publication_status==="archived"?"Archived":"Draft");
state.dataset.state=d.publication_status==="published"?"enabled":"paused";title.append(name,code);head.append(title,state);card.append(head);
if(d.preview_url){const img=document.createElement("img");img.className="envelope-preview";img.src=d.preview_url;img.alt="Private preview of "+d.design_name;img.loading="lazy";card.append(img);}
if(d.design_description)card.append(node("p","envelope-description",d.design_description));
const assets=d.assets||[], roles=["envelope_exterior","envelope_flap","envelope_seal","envelope_preview","envelope_interior","envelope_texture","envelope_decoration"];
const assetBox=node("div","envelope-assets");for(const role of roles){const count=assets.filter(a=>a.asset_role===role&&a.is_active).length;const item=node("span","envelope-asset",role.replaceAll("_"," ")+" · "+count);if(count)item.dataset.ready="true";assetBox.append(item);}card.append(assetBox);
const actions=node("div","envelope-actions");
if(d.publication_status==="draft"){
const form=node("form","envelope-upload"), roleLabel=node("label","admin-field","Artwork layer"), role=node("select");role.name="asset_role";for(const r of roles){const o=node("option","",r.replaceAll("_"," "));o.value=r;role.append(o);}roleLabel.append(role);
const fileLabel=node("label","admin-field","Choose image"),file=document.createElement("input");file.type="file";file.name="file";file.accept="image/png,image/jpeg,image/webp";file.required=true;fileLabel.append(file);
const upload=node("button","admin-button admin-button--secondary","Upload artwork");upload.type="submit";form.append(roleLabel,fileLabel,upload);
form.addEventListener("submit",async e=>{e.preventDefault();if(busy)return;busy=true;upload.disabled=true;const fd=new FormData();fd.set("design_id",d.id);fd.set("asset_role",role.value);fd.set("file",file.files[0]);try{await request("POST",fd);await load();announce("Artwork uploaded to private storage.");}catch(err){announce(err.message,"error");}finally{busy=false;upload.disabled=false;}});
const publish=node("button","admin-button admin-button--primary","Publish design");publish.type="button";publish.addEventListener("click",async()=>{if(busy||!globalThis.confirm("Publish "+d.design_name+"? It will become available in the sender's digital-envelope selector."))return;busy=true;publish.disabled=true;try{await request("POST",{action:"publish",design_id:d.id});await load();announce("Envelope design published and available to the customer catalogue.");}catch(err){announce(err.message,"error");}finally{busy=false;publish.disabled=false;}});
const edit=node("form","envelope-edit"),nm=node("input");nm.name="design_name";nm.value=d.design_name;nm.maxLength=120;nm.required=true;const desc=document.createElement("textarea");desc.name="design_description";desc.maxLength=500;desc.value=d.design_description||"";const save=node("button","admin-button admin-button--secondary","Save draft details");save.type="submit";edit.append(node("label","admin-field","Display name"),nm,node("label","admin-field","Description"),desc,save);
edit.addEventListener("submit",async e=>{e.preventDefault();if(busy)return;busy=true;save.disabled=true;try{await request("POST",{action:"update",design_id:d.id,design_name:nm.value,design_description:desc.value});await load();announce("Draft details saved.");}catch(err){announce(err.message,"error");}finally{busy=false;save.disabled=false;}});
actions.append(form,edit,publish);
}else if(d.publication_status==="published"){
const archive=node("button","admin-button admin-button--quiet","Archive design");archive.addEventListener("click",async()=>{if(busy||!globalThis.confirm("Archive this envelope? New gifts will no longer be able to select it; existing gift snapshots remain intact."))return;busy=true;archive.disabled=true;try{await request("POST",{action:"archive",design_id:d.id});await load();announce("Envelope design archived.");}catch(err){announce(err.message,"error");}finally{busy=false;archive.disabled=false;}});actions.append(archive);
}
card.append(actions,node("p","envelope-updated","Last updated: "+fmt(d.updated_at)));list.append(card);
}
}
async function load(){const result=await request();if(!Array.isArray(result.designs))throw new Error("The catalogue response is invalid.");designs=result.designs;render();workspace.hidden=false;accessPanel.hidden=true;}
$("#create-form").addEventListener("submit",async e=>{e.preventDefault();if(busy)return;const form=e.currentTarget;const data=Object.fromEntries(new FormData(form));data.action="create";data.display_order=Number(data.display_order||0);busy=true;const button=form.querySelector("button");button.disabled=true;try{await request("POST",data);form.reset();form.elements.display_order.value="0";await load();announce("Digital envelope draft created. Upload its required artwork before publication.");}catch(err){announce(err.message,"error");}finally{busy=false;button.disabled=false;}});
$("#refresh-designs").addEventListener("click",()=>load().catch(e=>announce(e.message,"error")));
async function start(){try{config=getRuntimeConfig();supabase=getSupabaseClient();const {data,error}=await supabase.auth.getUser();if(error||!data?.user){$("#access-title").textContent="Sign in to administer envelope designs";$("#admin-access-message").textContent="This workspace requires a verified administrator session.";$("#admin-login-link").hidden=false;return;}$("#admin-identity").textContent=data.user.email||"Authenticated administrator";$("#admin-sign-out").hidden=false;await load();}catch(e){announce(e.message,"error");if(e.status===403){$("#access-title").textContent="Global gift-operation permission required";$("#admin-access-message").textContent="Your account is signed in but is not authorised to manage digital envelope designs.";accessPanel.hidden=false;}else if(e.status===401){$("#access-title").textContent="Your session has expired";$("#admin-login-link").hidden=false;accessPanel.hidden=false;}}}
$("#admin-sign-out").addEventListener("click",async()=>{try{await signOut();globalThis.location.assign("/auth/login.html");}catch{announce("Sign out could not be confirmed.","error");}});
start();
