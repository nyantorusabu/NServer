// Presentation projection from the authorized score response. These values
// are never sent by the game when starting play or submitting a receipt.
export function rankSource(value,revision=null){
 if(!value||!['rlpack','rlmap'].includes(value.format)||typeof value.workId!=='string'||
    !/^[A-Za-z0-9_-]{1,128}$/.test(value.workId)||typeof value.version!=='string'||
    value.version.length<1||value.version.length>64||/[\\/\u0000-\u001f\u007f]/.test(value.version)||
    !Number.isSafeInteger(value.ordinal)||value.ordinal<0||value.ordinal>32767||
    typeof value.title!=='string'||!value.title.trim()||value.title.length>160||/[\u0000-\u001f\u007f]/.test(value.title))return null;
 if(revision&&(revision.itemId!==value.workId||revision.itemVersion!==value.version||revision.ordinal!==value.ordinal))return null;
 return {format:value.format,workId:value.workId,version:value.version,title:value.title,ordinal:value.ordinal};
}
export const rankSourceLabel=source=>source?(source.format==='rlpack'?'Pack：':'Map：')+source.title+'（版 '+source.version+'）':'';
