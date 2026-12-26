import{CARD_PALETTES}from"./instruction-parser.js";
const W=600,H=840;
function esc(v){return String(v).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&apos;");}
function copy(v,max){const s=String(v||"").normalize("NFC").trim();if(s.length>max||/[\u0000-\u001f\u007f]/.test(s))throw new TypeError("Card text exceeds the permitted length.");return s;}
function rose(x,y,scale,p,rotate=0){let petals="";for(let i=0;i<8;i++)petals+=`<ellipse cx="${x}" cy="${y-20}" rx="13" ry="23" transform="rotate(${i*45} ${x} ${y})" fill="${p.rose}" stroke="#6D1730" stroke-opacity=".28"/>`;return`<g transform="translate(${x} ${y}) scale(${scale}) rotate(${rotate}) translate(${-x} ${-y})">${petals}<circle cx="${x}" cy="${y}" r="12" fill="#6E1830"/><circle cx="${x}" cy="${y}" r="5" fill="#DDAA62"/><path d="M${x-4} ${y+12}q-22 30 -8 57q18 -15 17 -48" fill="#28634A"/><path d="M${x+4} ${y+18}q22 22 37 16q-8 23 -39 5" fill="#397A58"/></g>`;}
function heart(x,y,s,c){return`<path d="M${x} ${y+s*.34}C${x-s*.95} ${y-s*.28},${x-s*.55} ${y-s*.95},${x} ${y-s*.42}C${x+s*.55} ${y-s*.95},${x+s*.95} ${y-s*.28},${x} ${y+s*.34}Z" fill="${c}" opacity=".88"/>`;}
function ribbon(){return'<g fill="none" stroke="#C49A52" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"><path d="M300 0V840" opacity=".2"/><path d="M300 110C190 35 150 160 278 190C330 205 330 120 300 110Z"/><path d="M300 110C410 35 450 160 322 190C270 205 270 120 300 110Z"/><path d="M300 110L270 250L300 230L330 250Z" fill="#C49A52" stroke-width="2"/></g>';}
function wrap(s){const lines=[];let line="";for(const word of s.split(/\s+/)){const next=line?line+" "+word:word;if(next.length>34&&line){lines.push(line);line=word;}else line=next;}if(line)lines.push(line);if(lines.length>5)throw new TypeError("Shorten the message so it fits beautifully on the card.");return lines;}
export function composeGiftCardSvg(input={}){
 const p=CARD_PALETTES[input.palette]||CARD_PALETTES.champagne,e=Array.isArray(input.elements)?input.elements:[],message=copy(input.message,600),recipient=copy(input.recipient,80),sender=copy(input.sender,80),theme=esc(input.theme||"A thoughtful gift"),a=[];
 a.push(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Custom Rewario gift card">`);
 a.push(`<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${p.soft}"/><stop offset="1" stop-color="${p.background}"/></linearGradient><pattern id="grain" width="18" height="18" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r=".7" fill="${p.accent}" opacity=".15"/></pattern></defs><rect width="600" height="840" rx="24" fill="url(#bg)"/><rect x="18" y="18" width="564" height="804" rx="18" fill="none" stroke="#C49A52" stroke-width="2"/><rect x="28" y="28" width="544" height="784" rx="14" fill="url(#grain)"/>`);
 if(e.includes("ribbon"))a.push(ribbon());
 if(e.includes("rose")){const s=Number.isFinite(input.roseScale)?Math.min(1.8,Math.max(.65,input.roseScale)):1;a.push(rose(95,130,s,p,-12),rose(505,700,s*.82,p,18));}
 if(e.includes("heart")){const pts=input.heartPlacement==="upper-right"?[[490,115,38],[440,170,22]]:input.heartPlacement==="upper-left"?[[110,115,38],[160,170,22]]:input.heartPlacement==="center"?[[300,245,34],[350,275,19]]:[[470,155,32],[125,680,25]];pts.forEach(([x,y,s],i)=>a.push(heart(x,y,s,i?p.accent:p.rose)));}
 if(e.includes("petals"))for(let i=0;i<13;i++){const x=65+(i*83)%470,y=240+(i*137)%390;a.push(`<ellipse cx="${x}" cy="${y}" rx="7" ry="13" transform="rotate(${i*31} ${x} ${y})" fill="${p.rose}" opacity=".34"/>`);}
 if(e.includes("stars"))for(let i=0;i<12;i++){const x=75+(i*97)%450,y=205+(i*71)%420;a.push(`<path d="M${x} ${y-8}L${x+2} ${y-2}L${x+8} ${y}L${x+2} ${y+2}L${x} ${y+8}L${x-2} ${y+2}L${x-8} ${y}L${x-2} ${y-2}Z" fill="${p.accent}" opacity=".65"/>`);}
 if(e.includes("confetti"))for(let i=0;i<24;i++){const x=55+(i*67)%490,y=190+(i*113)%470;a.push(`<circle cx="${x}" cy="${y}" r="3" fill="${i%2?p.accent:p.rose}" opacity=".55"/>`);}
 if(e.includes("leaves"))a.push('<path d="M75 300Q20 250 45 210Q95 220 75 300M525 520Q580 470 555 430Q505 440 525 520" fill="#397A58" opacity=".65"/>');
 a.push(`<image href="${esc(input.brandLogoHref || "/assets/images/brand/logo.svg")}" x="215" y="270" width="170" height="54" preserveAspectRatio="xMidYMid meet"/>`);
 a.push(`<text x="300" y="385" text-anchor="middle" font-family="Georgia,serif" font-size="17" letter-spacing="3" fill="${p.ink}">${theme.toUpperCase()}</text>`);
 if(recipient)a.push(`<text x="300" y="445" text-anchor="middle" font-family="Georgia,serif" font-size="28" fill="${p.ink}">For ${esc(recipient)}</text>`);
 wrap(message).forEach((line,i)=>a.push(`<text x="300" y="${510+i*31}" text-anchor="middle" font-family="Georgia,serif" font-size="19" fill="${p.ink}">${esc(line)}</text>`));
 if(sender)a.push(`<text x="300" y="735" text-anchor="middle" font-family="Georgia,serif" font-size="17" fill="${p.ink}">With love, ${esc(sender)}</text>`);
 a.push('<text x="300" y="785" text-anchor="middle" font-family="Arial,sans-serif" font-size="10" letter-spacing="2.5" fill="#A17B42">THOUGHTFULLY GIVEN. FREELY CHOSEN.</text></svg>');
 return a.join("");
}
