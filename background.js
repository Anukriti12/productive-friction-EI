// background.js
// This runs silently in the background, invisible to the user.
// Its job: make API calls to Claude on behalf of the content script.
// We do API calls here (not in content.js) because browsers block
// direct API calls from page scripts for security reasons.

// Listen for messages from content.js
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

  // Handle two types of requests:
  // 1. "identifyClaims" - analyze paper text, return important claims
  // 2. "getExpertAnswer" - given a claim, return an expert explanation

  if (message.type === 'identifyClaims') {
    handleIdentifyClaims(message.paperText, message.claimCount)
      .then(claims => sendResponse({ success: true, claims }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true; // IMPORTANT: tells Chrome to wait for async response
  }

  if (message.type === 'getExpertAnswer') {
    handleGetExpertAnswer(message.claim, message.context)
      .then(answer => sendResponse({ success: true, answer }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }
});


// ─── FUNCTION 1: Identify important claims in the paper ───────────────────────
async function handleIdentifyClaims(paperText, claimCount) {
  const { apiKey } = await chrome.storage.local.get('apiKey');

  if (!apiKey) throw new Error('No API key set. Click the extension icon to add one.');

  // Truncate paper text if it's very long (API has token limits)
  const truncated = paperText.slice(0, 8000);

  const prompt = `You are helping a researcher engage in deep reading of a scientific paper.

Here is the paper text (may be truncated):
---
${truncated}
---

Identify exactly ${claimCount} important empirical claims, key assertions, or significant findings from this paper that would genuinely benefit from elaborative interrogation — where asking "why is this true?" would deepen understanding.

Rules for selecting claims:
- Must be specific, non-obvious claims (not background definitions)
- Should be 15-40 words long, copied exactly from the text
- Should represent central findings, surprising results, or important theoretical points
- Should be things where explaining WHY they are true requires connecting to broader knowledge

Return ONLY a JSON array of exact quote strings. No explanation, no markdown, no extra text.
Example format: ["claim one here", "claim two here", "claim three here"]`;

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'   // ← add this line
    },
    body: JSON.stringify({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 1000,
      messages: [{ role: 'user', content: prompt }]
    })
  });

  if (!response.ok) {
    const err = await response.json();
    throw new Error(err.error?.message || 'API call failed');
  }

  const data = await response.json();
  const text = data.content[0].text.trim();

  // Parse the JSON array Claude returned
  try {
    const claims = JSON.parse(text);
    if (!Array.isArray(claims)) throw new Error('Expected array');
    return claims;
  } catch (e) {
    // If Claude added any surrounding text, try to extract the array
    const match = text.match(/\[[\s\S]*\]/);
    if (match) return JSON.parse(match[0]);
    throw new Error('Could not parse claims from response');
  }
}


// ─── FUNCTION 2: Generate expert answer for a given claim ─────────────────────
async function handleGetExpertAnswer(claim, context) {
  const { apiKey } = await chrome.storage.local.get('apiKey');

  if (!apiKey) throw new Error('No API key set.');

  const prompt = `A researcher is reading a scientific paper and encountered this important claim:

"${claim}"

Here is some surrounding context from the paper:
"${context}"

Generate a concise, insightful expert explanation (3-5 sentences) of:
1. Why this claim is true — the underlying mechanisms or evidence
2. How it connects to broader concepts in the field
3. What makes it significant or non-obvious

Write as if explaining to an advanced graduate student. Be substantive, not generic.`;

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'   // ← add this line
    },
    body: JSON.stringify({
      model: 'claude-sonnet-4-20250514',
      max_tokens: 400,
      messages: [{ role: 'user', content: prompt }]
    })
  });

  if (!response.ok) {
    const err = await response.json();
    throw new Error(err.error?.message || 'API call failed');
  }

  const data = await response.json();
  return data.content[0].text.trim();
}
