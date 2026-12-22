// Shared Ne:Laser settings wire schema. Never walk all origin storage: scores, sessions and replays are separate.
export const edit='rustlaser-edit-style',legacyEdit='rustlaser-editor-style';
const json=x=>{try{return JSON.parse(x);}catch{return null;}};
const within=(x,a,b)=>Number.isFinite(x)&&x>=a&&x<=b;
const integer=(x,a,b)=>Number.isSafeInteger(x)&&within(x,a,b);
const one=(...values)=>x=>values.includes(x)?x:null;
const number=(a,b,whole=false)=>x=>typeof x==='string'&&/^-?\d+(\.\d+)?$/.test(x)&&(whole?integer:within)(+x,a,b)?String(+x):null;
const flag=one('0','1');
export const validators=Object.freeze({
 'rustlaser-offset':number(-500,500),
 'rustlaser-scroll-speed':number(1,9),
 'rustlaser-sfx-offset':number(-200,200,true),
 'rustlaser-touch-enabled':flag,
 'rustlaser-touch-layout':x=>x==='dynamic'?'note':one('fixed','equal','note')(x),
 'rustlaser-screen-mode':x=>x==='full'?'native':one('scratch','native')(x),
 'rustlaser-ui-style':one('nelaser','nodenote'),
 [edit]:one('re013','ne013','nodenote'),
 'rustlaser-just-percent-display':flag,
 'rustlaser-timing-bar-display':flag,
 'nelaser-initial-four-count':flag,
 'rustlaser-practice-mode':one('off','fc','aj'),
 'rustlaser-skip-intro-ms':number(0,9999000,true),
 'nelaser-replay-keep':number(0,Number.MAX_SAFE_INTEGER,true),
 'nelaser-replay-webm-height-v1':one('360','720','1080'),
 'rustlaser-lane-keys':raw=>{
  const x=json(raw);
  return Array.isArray(x)&&x.length===4&&new Set(x).size===4&&x.every(k=>
   typeof k==='string'&&/^(?:Key[A-Z]|Digit[0-9]|Arrow(?:Left|Up|Right|Down)|Space)$/.test(k))?JSON.stringify(x):null;
 },
 'rustlaser-audio-volume':raw=>{
  const x=json(raw);
  return x&&Object.keys(x).length===2&&Object.hasOwn(x,'music')&&Object.hasOwn(x,'sfx')&&integer(x.music,0,100)&&integer(x.sfx,0,100)?JSON.stringify({music:x.music,sfx:x.sfx}):null;
 },
});

export const neSettingKeys=Object.freeze(Object.keys(validators));
export function normalizeNeSettings(input){
 if(input===null||typeof input!=='object'||Array.isArray(input)||![Object.prototype,null].includes(Object.getPrototypeOf(input)))throw TypeError('Invalid game settings');
 const result={};
 for(const [key,value] of Object.entries(input)){
  const safe=Object.hasOwn(validators,key)&&typeof value==='string'&&value.length<=2048&&validators[key](value);
  if(typeof safe!=='string')throw TypeError('Unknown setting or invalid value');
  result[key]=safe;
 }
 return result;
}
// Read known values, retaining the original Edit key fallback; no token or unrelated key enumeration.
export function readNeSettings(storage){
 const out={};
 for(const key of neSettingKeys){
  const raw=storage.getItem(key)??(key===edit?storage.getItem(legacyEdit):null),safe=typeof raw==='string'&&raw.length<=2048?validators[key](raw):null;
  if(typeof safe==='string')out[key]=safe;
 }
 return out;
}
