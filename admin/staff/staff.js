import { getRuntimeConfig } from "/js/config.js";
import { getSupabaseClient } from "/js/supabase.js";

const alertBox=document.querySelector("#staff-directory-alert");
const identity=document.querySelector("#staff-directory-identity");
const signOut=document.querySelector("#staff-directory-sign-out");
const results=document.querySelector("#staff-directory-results");
const summaryRoot=document.querySelector("#staff-directory-summary");
const rolesRoot=document.querySelector("#staff-role-grid");
const roleCount=document.querySelector("#staff-role-count");
const assignmentsRoot=document.querySelector("#staff-assignment-rows");
const assignmentCount=document.querySelector("#staff-assignment-count");
const permissionsRoot=document.querySelector("#staff-permission-list");
let client,config;
function node(tag,className,text){const element=document.createElement(tag);if(className)element.className=className;if(text!==undefined)element.textContent=String(text);return element;}
function announce(message,kind="info"){alertBox.textContent=message;alertBox.dataset.kind=kind;}
function date(value){if(!value)return "—";return new Intl.DateTimeFormat("en-NG",{dateStyle:"medium",timeZone:"Africa/Lagos"}).format(new Date(value));}
async function token(){const {data}=await client.auth.getSession();if(!data?.session?.access_token)throw new Error("Your session has expired. Sign in again.");return data.session.access_token;}
async function loadDirectory(){
 const response=await fetch(new URL("/functions/v1/admin-staff-directory",config.supabaseUrl),{
  method:"POST",headers:{Authorization:"Bearer "+await token(),"Content-Type":"application/json",Accept:"application/json"},
  body:"{}",cache:"no-store",credentials:"omit",redirect:"error"
 });
 let payload;try{payload=await response.json();}catch{throw new Error("The staff directory returned an unreadable response.");}
 if(!response.ok||payload?.success!==true){const error=new Error(payload?.message||"The staff directory could not be loaded.");error.status=response.status;throw error;}
 return payload.data;
}
function render(data){
 const counts=[
  ["Defined roles",data.roles.length],
  ["Permissions",data.permissions.length],
  ["Role assignments",data.summary.assigned_role_count],
  ["Regional assignments",data.summary.regional_assignment_count],
  ["Global Super Admin",data.summary.global_super_admin_count===1?"1 active":"Not assigned"]
 ];
 summaryRoot.replaceChildren(...counts.map(([label,value])=>{const card=node("article","staff-summary-card");card.append(node("span","",label),node("strong","",value));return card;}));
 roleCount.textContent=data.roles.length+" roles";
 rolesRoot.replaceChildren();
 for(const role of data.roles){
  const card=node("article","staff-role-card");
  const heading=node("div","staff-role-card__heading");
  heading.append(node("strong","",role.role_name),node("span","staff-role-key",role.role_key));
  card.append(heading,node("p","",role.description||"No role description has been supplied."));
  card.append(node("small","",role.permission_count+" mapped permissions"+(role.is_system_role?" · System role":"")));
  const chips=node("div","staff-permission-chips");
  for(const key of role.permissions){const chip=node("span","",key);chips.append(chip);}
  card.append(chips);rolesRoot.append(card);
 }
 assignmentCount.textContent=data.assignments.length+" role/scope groups";
 assignmentsRoot.replaceChildren();
 for(const item of data.assignments){
  const row=document.createElement("tr");
  for(const value of [item.role_key,item.scope_type,item.scope_id,item.assignment_count,date(item.latest_assignment_at)])row.append(node("td","",value));
  assignmentsRoot.append(row);
 }
 if(!data.assignments.length){const row=document.createElement("tr"),cell=node("td","staff-empty","No staff role assignments are recorded.");cell.colSpan=5;row.append(cell);assignmentsRoot.append(row);}
 permissionsRoot.replaceChildren();
 for(const permission of data.permissions){const item=node("article","staff-permission");item.append(node("strong","",permission.permission_key),node("span","",permission.description));permissionsRoot.append(item);}
 results.hidden=false;identity.textContent="Global Super Admin";announce("Staff role directory loaded. This page is read-only.","success");
}
async function init(){
 try{
  config=getRuntimeConfig();client=getSupabaseClient();
  const {data}=await client.auth.getSession();
  if(!data?.session?.access_token){identity.textContent="Sign-in required";announce("Sign in with your global Super Admin account to view staff roles.","warning");return;}
  signOut.hidden=false;identity.textContent="Authenticated — verifying role scope";
  render(await loadDirectory());
 }catch(error){if(error.status===403)identity.textContent="Access restricted";announce(error.message,"error");}
}
signOut.addEventListener("click",async()=>{await client.auth.signOut();location.href="/";});
void init();
