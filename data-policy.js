import { readFile } from 'node:fs/promises';
import path from 'node:path';

const CHANNELS = ['asr', 'audioVerification', 'llm', 'magpie', 'notion', 'cognee'];
const approved = 'external-provider-approved';

function originOf(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('invalid origin');
  return url.origin;
}

async function readPolicy(dataDir) {
  const configured = process.env.MEETINGS_DATA_POLICY;
  try {
    const policy = JSON.parse(await readFile(configured || path.join(dataDir, 'transmission-policy.json'), 'utf8'));
    if (!policy || typeof policy !== 'object' || Array.isArray(policy) || Object.entries(policy).some(([key, list]) =>
      !CHANNELS.includes(key) || !Array.isArray(list) || list.some(url => typeof url !== 'string' || originOf(url) !== url))) throw new Error('invalid policy');
    return policy;
  } catch (error) {
    if (!configured && error.code === 'ENOENT') return null;
    throw Object.assign(new Error('資料傳輸政策無法讀取或格式錯誤，已停止外送'), { status: 403 });
  }
}

export async function assertDataTransfer(channels, endpoint, dataDir) {
  const targets = Array.isArray(channels) ? channels : [channels];
  const policy = await readPolicy(dataDir);
  const origin = originOf(endpoint);
  for (const channel of targets) {
    // Installing a policy opts into explicit allowlisting. A missing policy keeps existing routes,
    // but secondary ASR still requires explicit authorization (including benchmark runs).
    if (!CHANNELS.includes(channel) || (policy ? !policy[channel]?.includes(origin) : channel === 'audioVerification')) {
      throw Object.assign(new Error(`資料傳輸政策未核准 ${channel} 的目的地`), { status: 403 });
    }
  }
}

export function externalKnowledge(knowledge, channels) {
  const targets = Array.isArray(channels) ? channels : [channels];
  const canSend = entry => entry?.scope === approved && Array.isArray(entry.destinations)
    && targets.every(target => entry.destinations.includes(target));
  return {
    glossary: (Array.isArray(knowledge?.glossary) ? knowledge.glossary : []).filter(canSend),
    notes: (Array.isArray(knowledge?.notes) ? knowledge.notes : []).filter(canSend).map(n => n.text),
  };
}

export function externalTerms(knowledge, channels, terms) {
  const entries = Array.isArray(knowledge?.glossary) ? knowledge.glossary : [];
  const eligible = new Set(externalKnowledge(knowledge, channels).glossary);
  const blocked = new Set(entries.filter(e => !eligible.has(e)).flatMap(e =>
    [e?.term, ...(Array.isArray(e?.aliases) ? e.aliases : [])]).filter(t => typeof t === 'string').map(t => t.trim().toLowerCase()));
  return terms.filter(t => !blocked.has(t.trim().toLowerCase()));
}
