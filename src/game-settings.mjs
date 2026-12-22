import {normalizeNeSettings} from '../web/ne-settings-schema.mjs';
// NUS subjects, object refs and operation revisions are opaque canonical UUIDs.
const isNusSubject=v=>typeof v==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(v);
import {reply} from '../score-service/handler.mjs';
import {createSettingsStore} from './settings-store.mjs';
export {GAME_SETTINGS} from './settings-store.mjs';
export const createGameSettings=opts=>createSettingsStore({...opts,normalizeNeSettings,isNusSubject,reply});
