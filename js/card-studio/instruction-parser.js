export const CARD_PALETTES = Object.freeze({
  champagne:{background:"#F5E8CE",ink:"#542033",accent:"#C49A52",rose:"#9D1837",soft:"#FFF8EB"},
  burgundy:{background:"#4A1023",ink:"#FFF4E2",accent:"#E2C17C",rose:"#D84A65",soft:"#761D38"},
  emerald:{background:"#0E513D",ink:"#FFF5E5",accent:"#E3C27D",rose:"#D84A65",soft:"#1C7557"},
  blush:{background:"#F7E2E4",ink:"#64283A",accent:"#C28A75",rose:"#B5264C",soft:"#FFF5F2"},
  ivory:{background:"#FBF7ED",ink:"#4D3B31",accent:"#B58A4B",rose:"#A52A43",soft:"#FFFFFF"},
  midnight:{background:"#20233B",ink:"#FFF6E7",accent:"#D7B66F",rose:"#D84A65",soft:"#343957"},
  crimson:{background:"#5A1028",ink:"#FFF4E8",accent:"#E4C17A",rose:"#D83C58",soft:"#7A1B39"},
  lavender:{background:"#EEE8F8",ink:"#40345C",accent:"#A58ACB",rose:"#A34D86",soft:"#FBF8FF"},
  ocean:{background:"#DCEBF2",ink:"#173B53",accent:"#B58A4B",rose:"#B34C5C",soft:"#F5FBFE"},
  onyx:{background:"#202124",ink:"#FFF4E2",accent:"#D6B66F",rose:"#C95B70",soft:"#34363A"},
  sage:{background:"#E4EDE3",ink:"#2F4A3B",accent:"#B58A4B",rose:"#A84B5B",soft:"#F8FBF4"}
});
const ELEMENTS=new Set(["rose","tulip","sunflower","lily","heart","ribbon","petals","stars","confetti","leaves","butterfly","balloons","cake","giftbox","crown","doves","music","geometric","clouds","moon","mountains"]);
function clone(value){return{theme:value?.theme||"elegant",palette:value?.palette||"champagne",background:value?.background||CARD_PALETTES.champagne.background,elements:Array.isArray(value?.elements)?[...value.elements]:[],heartPlacement:value?.heartPlacement||"balanced",flowerPlacement:value?.flowerPlacement||"balanced",heartCount:Number.isFinite(value?.heartCount)?Math.min(8,Math.max(0,value.heartCount)):2,roseCount:Number.isFinite(value?.roseCount)?Math.min(8,Math.max(0,value.roseCount)):2,roseScale:Number.isFinite(value?.roseScale)?Math.min(1.8,Math.max(.65,value.roseScale)):1,message:typeof value?.message==="string"?value.message:"",recipient:typeof value?.recipient==="string"?value.recipient:"",sender:typeof value?.sender==="string"?value.sender:""};}
/** @param {string} instruction @param {(Omit<ReturnType<typeof clone>, "elements"> & { elements: readonly string[] }) | null} [previous=null] */
export function parseDesignInstruction(instruction,previous=null){
 if(typeof instruction!=="string")throw new TypeError("Describe the card design in words.");
 const source=instruction.normalize("NFC").trim();if(!source||source.length>1200)throw new TypeError("Enter a design instruction of 1,200 characters or fewer.");
 const text=source.toLowerCase(),design=clone(previous);
 if(/\b(romantic|love|lover|valentine|anniversary|my love)\b/.test(text))design.theme="romantic";
 else if(/\b(birthday|born day)\b/.test(text))design.theme="birthday";
 else if(/\b(corporate|company|business|professional)\b/.test(text))design.theme="corporate";
 else if(/\b(celebration|congratulations|wedding|graduation)\b/.test(text))design.theme="celebration";
 else if(/\b(minimal|minimalist|simple|clean)\b/.test(text))design.theme="minimal";
 else if(/\b(luxury|elegant|premium|classy)\b/.test(text))design.theme="elegant";
 const styles=[
  ["watercolor",/\b(watercolor|watercolour|soft wash|painted wash)\b/,"lavender",["petals","clouds"]],
  ["vintage",/\b(vintage|retro|antique|heritage)\b/,"champagne",["ribbon","stars","leaves"]],
  ["foil",/\b(foil|metallic|gold foil|silver foil|rose gold)\b/,"onyx",["geometric","stars"]],
  ["art deco",/\b(art deco|deco style)\b/,"onyx",["geometric","ribbon","stars"]],
  ["abstract",/\b(abstract art|abstract design|modern abstract)\b/,"lavender",["geometric","confetti"]],
  ["landscape",/\b(landscape|scenery|mountains?|sunset|seascape)\b/,"ocean",["clouds","moon","mountains","leaves"]],
  ["botanical",/\b(botanical|garden|foliage art)\b/,"sage",["leaves","petals","butterfly"]],
  ["editorial",/\b(editorial|magazine cover|fashion illustration)\b/,"ivory",["geometric","stars"]],
  ["celestial",/\b(celestial|galaxy|starlit|night sky|cosmic)\b/,"midnight",["moon","stars","clouds"]],
  ["paper-cut",/\b(paper[- ]cut|cut paper|layered paper)\b/,"blush",["geometric","petals"]]
 ];
 for(const [,pattern,palette,motifs] of styles)if(pattern.test(text)){design.palette=palette;for(const motif of motifs)if(!design.elements.includes(motif)&&design.elements.length<10)design.elements.push(motif);break;}
 const palettes=[["champagne",/\b(champagne|gold(?!\s+foil)|golden)\b/],["burgundy",/\b(burgundy|wine red|maroon)\b/],["crimson",/\b(crimson|scarlet|ruby|red background|red theme)\b/],["emerald",/\b(emerald|forest green)\b/],["sage",/\b(sage|olive|moss green)\b/],["blush",/\b(blush|pink|rose pink)\b/],["lavender",/\b(lavender|purple|lilac|violet)\b/],["ocean",/\b(ocean|blue|teal|turquoise)\b/],["onyx",/\b(onyx|black|charcoal|black tie)\b/],["ivory",/\b(ivory|cream|white)\b/],["midnight",/\b(midnight|navy|dark blue)\b/]];
 for(const [name,pattern] of palettes)if(pattern.test(text)){design.palette=name;break;}

 design.background=CARD_PALETTES[design.palette].background;
 const rules=[["rose",/\b(rose|roses|flower|flowers|floral)\b/],["tulip",/\b(tulip|tulips)\b/],["sunflower",/\b(sunflower|sunflowers)\b/],["lily",/\b(lily|lilies)\b/],["heart",/\b(heart|hearts)\b/],["ribbon",/\b(ribbon|bow)\b/],["petals",/\b(petal|petals)\b/],["stars",/\b(star|stars|sparkle|sparkles)\b/],["confetti",/\b(confetti)\b/],["leaves",/\b(leaf|leaves|foliage)\b/],["butterfly",/\b(butterfl(?:y|ies))\b/],["balloons",/\b(balloons?)\b/],["cake",/\b(cakes?|cupcakes?)\b/],["giftbox",/\b(gift box|gift boxes|present box|present boxes)\b/],["crown",/\b(crowns?)\b/],["doves",/\b(doves?|white birds)\b/],["music",/\b(music notes?|musical notes?)\b/],["geometric",/\b(geometric|geometry|abstract shapes?)\b/],["clouds",/\b(clouds?)\b/],["moon",/\b(moon|crescent)\b/],["mountains",/\b(mountains?|mountain range|hills?)\b/]];
 const quantityWords={one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8};
 const readQuantity=(match)=>/^\d+$/.test(match)?Number(match):quantityWords[match]||1;
 const heartQuantity=text.match(/\b(\d+|one|two|three|four|five|six|seven|eight)\s+(more\s+)?hearts?\b/);
 if(heartQuantity)design.heartCount=Math.min(8,Math.max(0,heartQuantity[2]?design.heartCount+readQuantity(heartQuantity[1]):readQuantity(heartQuantity[1])));
 else if(/\b(more|additional|extra)\s+hearts?\b|\badd\s+(?:some\s+)?hearts?\b/.test(text))design.heartCount=Math.min(8,design.heartCount+1);
 else if(/\b(lots of|many)\s+hearts?\b/.test(text))design.heartCount=5;
 else if(/\b(fewer|less)\s+hearts?\b/.test(text))design.heartCount=Math.max(1,design.heartCount-1);
 const roseQuantity=text.match(/\b(\d+|one|two|three|four|five|six|seven|eight)\s+(more\s+)?(?:roses?|flowers?|tulips?|sunflowers?|lilies)\b/);
 if(roseQuantity)design.roseCount=Math.min(8,Math.max(0,roseQuantity[2]?design.roseCount+readQuantity(roseQuantity[1]):readQuantity(roseQuantity[1])));
 else if(/\b(more|additional|extra)\s+(?:roses?|flowers?|tulips?|sunflowers?|lilies)\b|\badd\s+(?:some\s+)?(?:roses?|flowers?|tulips?|sunflowers?|lilies)\b/.test(text))design.roseCount=Math.min(8,design.roseCount+1);
 else if(/\b(lots of|many)\s+(?:roses?|flowers?|tulips?|sunflowers?|lilies)\b/.test(text))design.roseCount=5;
 else if(/\b(fewer|less)\s+(?:roses?|flowers?|tulips?|sunflowers?|lilies)\b/.test(text))design.roseCount=Math.max(1,design.roseCount-1);

 for(const [name,pattern] of rules)if(pattern.test(text))design.elements.includes(name)||design.elements.push(name);
 const removals=[["rose",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?(?:rose|roses|flower|flowers|floral)\b/],["tulip",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?tulips?\b/],["sunflower",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?sunflowers?\b/],["lily",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?lilies\b/],["heart",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?hearts?\b/],["ribbon",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?(?:ribbon|bow)\b/],["petals",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?petals?\b/],["stars",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?stars?\b/],["confetti",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?confetti\b/],["leaves",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?leaves?\b/],["butterfly",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?butterfl(?:y|ies)\b/],["balloons",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?balloons?\b/],["cake",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?cakes?\b/],["giftbox",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?gift\s+boxes?\b/],["crown",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?crowns?\b/],["doves",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?doves?\b/],["music",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?music\s+notes?\b/],["geometric",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?geometric\s+patterns?\b/],["clouds",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?clouds?\b/],["moon",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?(?:moon|crescent)\b/],["mountains",/\b(?:no|without|remove|exclude|take out)\s+(?:the\s+)?(?:mountains?|hills?)\b/]];
 for(const [name,pattern] of removals)if(pattern.test(text)){design.elements=design.elements.filter(item=>item!==name);if(name==="heart")design.heartCount=0;if(["rose","tulip","sunflower","lily"].includes(name))design.roseCount=0;}
 const targetsHearts=/\b(heart|hearts)\b/.test(text);
 if(targetsHearts&&/\b(upper right|upper-right|top right|top-right|right corner)\b/.test(text))design.heartPlacement="upper-right";
 else if(targetsHearts&&/\b(upper left|upper-left|top left|top-left|left corner)\b/.test(text))design.heartPlacement="upper-left";
 else if(targetsHearts&&/\b(center|middle)\b/.test(text))design.heartPlacement="center";
 const targetsFlowers=/\b(flower|flowers|rose|roses|tulip|tulips|sunflower|sunflowers|lily|lilies)\b/.test(text);
 if(targetsFlowers){
  if(/\b(upper left|top left|top-left|upper-left)\b/.test(text))design.flowerPlacement="upper-left";
  else if(/\b(upper right|top right|top-right|upper-right)\b/.test(text))design.flowerPlacement="upper-right";
  else if(/\b(lower left|bottom left|bottom-left|lower-left)\b/.test(text))design.flowerPlacement="lower-left";
  else if(/\b(lower right|bottom right|bottom-right|lower-right)\b/.test(text))design.flowerPlacement="lower-right";
  else if(/\b(top|upper)\b/.test(text))design.flowerPlacement="top";
  else if(/\b(bottom|lower)\b/.test(text))design.flowerPlacement="bottom";
  else if(/\b(center|middle|balanced)\b/.test(text))design.flowerPlacement="balanced";
 }
 if(/\b(bigger|larger|increase|enlarge)\b/.test(text)&&/\b(rose|roses|flower|flowers|tulip|tulips|sunflower|sunflowers|lily|lilies)\b/.test(text))design.roseScale=Math.min(1.8,design.roseScale+.2);
 if(/\b(smaller|reduce|shrink)\b/.test(text)&&/\b(rose|roses|flower|flowers|tulip|tulips|sunflower|sunflowers|lily|lilies)\b/.test(text))design.roseScale=Math.max(.65,design.roseScale-.2);
 if(/\b(minimal|minimalist|less decoration|simpler)\b/.test(text))design.elements=design.elements.filter(item=>["rose","ribbon"].includes(item));
 design.elements=[...new Set(design.elements)].filter(item=>ELEMENTS.has(item));
 const hasSupportedSignal =
  styles.some(([, pattern]) => pattern.test(text)) ||
  palettes.some(([, pattern]) => pattern.test(text)) ||
  rules.some(([, pattern]) => pattern.test(text)) ||
  /\\b(romantic|love|lover|valentine|anniversary|birthday|born day|corporate|company|business|professional|celebration|congratulations|wedding|graduation|minimal|minimalist|simple|clean|luxury|elegant|premium|classy|bigger|larger|increase|enlarge|smaller|reduce|shrink|more|additional|extra|fewer|less|many|lots of|one|two|three|four|five|six|seven|eight|upper|lower|top|bottom|center|middle|balanced|right|left|remove|exclude|without|take out|add|change|make|move|put|place|keep|no)\\b/.test(text);
 if (!hasSupportedSignal) {
  throw new TypeError("This request includes artwork the current Card Studio cannot create yet. Try describing a supported colour, flower, heart, ribbon, celebration motif or design style.");
 }
 return Object.freeze({...design,elements:Object.freeze(design.elements)});
}
export function updateCardCopy(design,fields={}){
 const next=clone(design);
 for(const key of ["message","recipient","sender"])if(fields[key]!==undefined){if(typeof fields[key]!=="string"||fields[key].length>(key==="message"?600:80))throw new TypeError("Card "+key+" is too long or invalid.");next[key]=fields[key].normalize("NFC").trim();}
 return Object.freeze({...next,elements:Object.freeze(next.elements)});
}
