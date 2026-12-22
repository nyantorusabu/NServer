// Shared wire contract. The old 16-key client rejects extra keys instead of ignoring them.
export const settingsMedia='application/vnd.ne.settings.v2+json';
export const initialCountKey='nelaser-initial-four-count';
export const readsExtendedSettings=headers=>(headers.get('accept')||'').split(',').some(v=>v.trim().toLowerCase()===settingsMedia);
export function representedSettings(settings,extended){
 if(extended||!Object.hasOwn(settings,initialCountKey))return settings;
 const {[initialCountKey]:unused,...older}=settings;return older;
}
export const absentExtendedSetting=settings=>!Object.hasOwn(settings,initialCountKey);
export function preserveUnspecifiedSettings(settings,prior){
 return absentExtendedSetting(settings)&&Object.hasOwn(prior,initialCountKey)?{...settings,[initialCountKey]:prior[initialCountKey]}:settings;
}
