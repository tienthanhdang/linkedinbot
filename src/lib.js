// Ham thuan (khong phu thuoc Cloudflare) - de test duoc bang node.

const RESERVED = new Set("\\|{}@[]()<>*_~#".split(""));

const escapeLittle = (s) => [...s].map((c) => (RESERVED.has(c) ? "\\" + c : c)).join("");

/** LinkedIn "commentary" dung little-text format: escape ky tu dac biet, hashtag -> {hashtag|\#|Tag} */
export function toLittleText(text) {
  let out = "";
  let i = 0;
  for (const m of text.matchAll(/#([\p{L}\p{N}_]+)/gu)) {
    out += escapeLittle(text.slice(i, m.index));
    out += "{hashtag|\\#|" + m[1] + "}";
    i = m.index + m[0].length;
  }
  return out + escapeLittle(text.slice(i));
}

export function systemPrompt(ctaLink) {
  return `You ghost-write LinkedIn posts for Tien Dang Thanh, a B2B sales & business
development manager at TeamWork Vietnam (SAP partner) specializing in SAP IBP, S/4HANA, SCM, eWM,
AWS/Azure for supply chain. Audience: supply-chain/logistics leaders and IT decision-makers in Vietnam.

Format (match his existing posts exactly):
- Vietnamese version first: emoji headline, 1-2 sentence hook, 3-5 bullet points starting with ✅,
  one question or call to action, then the link ${ctaLink}
- A separator line: ===========================
- English version of the same content, same structure
- Final line: 5-8 hashtags (e.g. #SAP #SAPIBP #SupplyChain #DigitalTransformation #TeamWork)
- Under 1,800 characters total. Practical, concrete, no hype, no invented statistics or customer names.
- If you mention SAP release facts, keep them general unless certain.
Output ONLY the post text, nothing else.`;
}

export function pickTopic(topics, usedTopics) {
  const fresh = topics.filter((t) => !usedTopics.has(t));
  const pool = fresh.length ? fresh : topics;
  return pool[Math.floor(Math.random() * pool.length)];
}

export function postBody(authorUrn, text) {
  return {
    author: authorUrn,
    commentary: toLittleText(text),
    visibility: "PUBLIC",
    distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
  };
}

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
