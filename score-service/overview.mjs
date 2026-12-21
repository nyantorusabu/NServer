// Storage-independent result metadata rules. Call on records already scoped
// to one mapHash and the viewer's audience. The DB queries real data; it should
// aggregate in SQL or materialize a cache before enabling a public endpoint.
export const overviewFields=Object.freeze(['title','author','difficulty']);
const fields=overviewFields;
const cap={title:180,author:120,difficulty:80};
const bytes=new TextEncoder();
const signedLex=(a,b)=>{
 const u=bytes.encode(a),v=bytes.encode(b);
 for(let i=0,n=Math.min(u.length,v.length);i<n;i++){if(u[i]!==v[i])return u[i]-v[i];}
 return u.length-v.length;
};
export function snapshotOverview(value) {
 const out={};
 for(const key of fields){
  const raw=typeof value?.[key]==='string'?value[key]:'';
  // Keep it text. Unicode NFC and space folding make the same display vote
  // together without conflating full/halfwidth titles or distinct case.
  out[key]=Array.from(raw.normalize('NFC').replace(/\s+/gu,' ').replace(/[\u0000-\u001f\u007f]/gu,'').replace(/ +/g,' ').trim())
   .slice(0,cap[key]).join('').trimEnd();
 }
 return out;
}
export function overviewKey(value){const normalized=snapshotOverview(value);return JSON.stringify(fields.map(k=>normalized[k]));}
export function unpackOverview(key){
 const [title,author,difficulty]=JSON.parse(key);
 return {title,author,difficulty};
}
export function preferredOverview(verifiedRows){
 const latestByActor=new Map();
 for(const row of verifiedRows){
  const {actorId,submissionId,overview}=row;
  if(!Number.isSafeInteger(actorId)||actorId<1||!Number.isSafeInteger(submissionId)||submissionId<1)continue;
  const prev=latestByActor.get(actorId);
  if(!prev||submissionId>prev.submissionId)latestByActor.set(actorId,{submissionId,overview:snapshotOverview(overview)});
 }
 const totals=new Map();
 for(const {overview} of latestByActor.values()){
  const key=overviewKey(overview);
  const row=totals.get(key);
  if(row)row.votes++;else totals.set(key,{overview,votes:1});
 }
 let winner=null;
 for(const [key,row] of totals){
  if(!winner||row.votes>winner.votes||(row.votes===winner.votes&&signedLex(key,winner.key)<0))winner={key,...row};
 }
 return winner?.overview??null;
}
export function overviewDifferences(base,submitted){
 const overview=snapshotOverview(submitted),differences={};
 if(!base)return differences;
 for(const k of fields)if(overview[k]!==base[k])differences[k]=overview[k];
 return differences;
}
