// background.js
// Only job: call Claude API when content.js asks for it.
// Secrets are loaded from config.js (not tracked in git — see config.example.js)

const API_KEY              = CONFIG.ANTHROPIC_API_KEY;
const CLAIMS_TO_HIGHLIGHT  = 10;       // <-- change this number to show more/fewer claims

const DRIVE_CONFIG = {
  folderId:    CONFIG.DRIVE_FOLDER_ID,
  clientEmail: CONFIG.DRIVE_CLIENT_EMAIL,
  privateKey:  CONFIG.DRIVE_PRIVATE_KEY,
};

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

  if (message.type === "identifyClaims") {
    identifyClaims(message.paperText)
      .then(claims => sendResponse({ ok: true, claims }))
      .catch(err   => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === "getExpertAnswer") {
    getExpertAnswer(message.claim, message.context)
      .then(answer => sendResponse({ ok: true, answer }))
      .catch(err   => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (message.type === "getConfig") {
    sendResponse({ claimCount: CLAIMS_TO_HIGHLIGHT });
    return false;
  }
});


async function identifyClaims(paperText) {
  const n = CLAIMS_TO_HIGHLIGHT;
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": API_KEY,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true"
    },
    body: JSON.stringify({
      model: "claude-sonnet-4-20250514",
      max_tokens: 800,
      messages: [{
        role: "user",
        content: `You are helping a reading comprehension study. From the paper below, identify exactly ${n} important empirical claims or key findings that would benefit from elaborative interrogation — where asking "why is this true?" deepens understanding.

Paper text:
---
${paperText.slice(0, 8000)}
---

Rules:
- Copy each claim EXACTLY word-for-word from the paper (20–60 words)
- Pick specific, non-obvious findings or theoretical assertions
- Avoid background sentences, definitions, or methodology descriptions

Return ONLY a valid JSON array of strings. No markdown, no explanation.
Example: ["first claim here", "second claim here"]`
      }]
    })
  });

  if (!res.ok) {
    const e = await res.json();
    throw new Error(e.error?.message || "API error " + res.status);
  }

  const data = await res.json();
  const text = data.content[0].text.trim();

  try { return JSON.parse(text); } catch (_) {
    const m = text.match(/\[[\s\S]*\]/);
    if (m) return JSON.parse(m[0]);
    throw new Error("Could not parse claims from Claude response");
  }
}


async function getExpertAnswer(claim, context) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": API_KEY,
      "anthropic-version": "2023-06-01",
      "anthropic-dangerous-direct-browser-access": "true"
    },
    body: JSON.stringify({
      model: "claude-sonnet-4-20250514",
      max_tokens: 350,
      messages: [{
        role: "user",
        content: `A researcher is reading a scientific paper and encountered this claim:
"${claim}"

Context from paper: "${context.slice(0, 400)}"

Write a concise expert explanation (3-4 sentences) of:
1. Why this is true - the underlying mechanism or evidence
2. How it connects to broader concepts in the field
3. What makes it significant or non-obvious

Audience: advanced graduate student.`
      }]
    })
  });

  if (!res.ok) {
    const e = await res.json();
    throw new Error(e.error?.message || "API error " + res.status);
  }
  const data = await res.json();
  return data.content[0].text.trim();
}


// ─── GOOGLE DRIVE UPLOAD ──────────────────────────────────────────────────────
// Uses a Google Service Account so students never need to log in.
// Setup: see config.example.js for required values and instructions.

async function uploadToDrive(filename, content) {
  if (!DRIVE_CONFIG.folderId) {
    throw new Error("Google Drive not configured — see config.example.js");
  }

  const token = await getServiceAccountToken();

  const metadata = JSON.stringify({
    name: filename,
    parents: [DRIVE_CONFIG.folderId],
    mimeType: "application/json"
  });

  const boundary = "study_upload_boundary";
  const body = [
    `--${boundary}`,
    "Content-Type: application/json; charset=UTF-8",
    "",
    metadata,
    `--${boundary}`,
    "Content-Type: application/json",
    "",
    content,
    `--${boundary}--`
  ].join("\r\n");

  const res = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart",
    {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${token}`,
        "Content-Type": `multipart/related; boundary=${boundary}`
      },
      body
    }
  );

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Drive API error ${res.status}`);
  }

  const result = await res.json();
  console.log("[Study] Uploaded to Drive:", result.id, filename);
  return result;
}


async function getServiceAccountToken() {
  const now    = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const claim  = {
    iss:   DRIVE_CONFIG.clientEmail,
    scope: "https://www.googleapis.com/auth/drive.file",
    aud:   "https://oauth2.googleapis.com/token",
    exp:   now + 3600,
    iat:   now
  };

  const b64Header = btoa(JSON.stringify(header)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const b64Claim  = btoa(JSON.stringify(claim)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
  const sigInput  = `${b64Header}.${b64Claim}`;

  const keyData   = DRIVE_CONFIG.privateKey
    .replace("-----BEGIN PRIVATE KEY-----", "")
    .replace("-----END PRIVATE KEY-----", "")
    .replace(/\n/g, "");
  const keyBytes  = Uint8Array.from(atob(keyData), c => c.charCodeAt(0));
  const cryptoKey = await crypto.subtle.importKey(
    "pkcs8", keyBytes.buffer,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false, ["sign"]
  );

  const encoder  = new TextEncoder();
  const sigBytes = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", cryptoKey, encoder.encode(sigInput));
  const b64Sig   = btoa(String.fromCharCode(...new Uint8Array(sigBytes)))
    .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");

  const jwt = `${sigInput}.${b64Sig}`;

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error_description || `Token error ${res.status}`);
  }

  const data = await res.json();
  return data.access_token;
}

// // background.js
// // Only job: call Claude API when content.js asks for it.

// const API_KEY = ""; // <-- paste your Anthropic API key here
// const CLAIMS_TO_HIGHLIGHT = 10;       // <-- change this number to show more/fewer claims

// chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

//   if (message.type === "identifyClaims") {
//     identifyClaims(message.paperText)
//       .then(claims => sendResponse({ ok: true, claims }))
//       .catch(err  => sendResponse({ ok: false, error: err.message }));
//     return true; // keep channel open for async
//   }

//   if (message.type === "getExpertAnswer") {
//     getExpertAnswer(message.claim, message.context)
//       .then(answer => sendResponse({ ok: true, answer }))
//       .catch(err   => sendResponse({ ok: false, error: err.message }));
//     return true;
//   }

//   // Return config values to content.js
//   if (message.type === "getConfig") {
//     sendResponse({ claimCount: CLAIMS_TO_HIGHLIGHT });
//     return false;
//   }
// });


// async function identifyClaims(paperText) {
//   const n = CLAIMS_TO_HIGHLIGHT;
//   const res = await fetch("https://api.anthropic.com/v1/messages", {
//     method: "POST",
//     headers: {
//       "Content-Type": "application/json",
//       "x-api-key": API_KEY,
//       "anthropic-version": "2023-06-01",
//       "anthropic-dangerous-direct-browser-access": "true"
//     },
//     body: JSON.stringify({
//       model: "claude-sonnet-4-20250514",
//       max_tokens: 800,
//       messages: [{
//         role: "user",
//         content: `You are helping a reading comprehension study. From the paper below, identify exactly ${n} important empirical claims or key findings that would benefit from elaborative interrogation — where asking "why is this true?" deepens understanding.

// Paper text:
// ---
// ${paperText.slice(0, 8000)}
// ---

// Rules:
// - Copy each claim EXACTLY word-for-word from the paper (20–60 words)
// - Pick specific, non-obvious findings or theoretical assertions
// - Avoid background sentences, definitions, or methodology descriptions

// Return ONLY a valid JSON array of strings. No markdown, no explanation.
// Example: ["first claim here", "second claim here"]`
//       }]
//     })
//   });

//   if (!res.ok) {
//     const e = await res.json();
//     throw new Error(e.error?.message || "API error " + res.status);
//   }

//   const data = await res.json();
//   const text = data.content[0].text.trim();

//   // Parse the JSON array
//   try { return JSON.parse(text); } catch (_) {
//     const m = text.match(/\[[\s\S]*\]/);
//     if (m) return JSON.parse(m[0]);
//     throw new Error("Could not parse claims from Claude response");
//   }
// }


// async function getExpertAnswer(claim, context) {
//   const res = await fetch("https://api.anthropic.com/v1/messages", {
//     method: "POST",
//     headers: {
//       "Content-Type": "application/json",
//       "x-api-key": API_KEY,
//       "anthropic-version": "2023-06-01",
//       "anthropic-dangerous-direct-browser-access": "true"
//     },
//     body: JSON.stringify({
//       model: "claude-sonnet-4-20250514",
//       max_tokens: 350,
//       messages: [{
//         role: "user",
//         content: `A researcher is reading a scientific paper and encountered this claim:
// "${claim}"

// Context from paper: "${context.slice(0, 400)}"

// Write a concise expert explanation (3-4 sentences) of:
// 1. Why this is true - the underlying mechanism or evidence
// 2. How it connects to broader concepts in the field
// 3. What makes it significant or non-obvious

// Audience: advanced graduate student.`
//       }]
//     })
//   });

//   if (!res.ok) {
//     const e = await res.json();
//     throw new Error(e.error?.message || "API error " + res.status);
//   }
//   const data = await res.json();
//   return data.content[0].text.trim();
// }

// // ─── GOOGLE DRIVE UPLOAD ──────────────────────────────────────────────────────
// // Uses a Google Service Account so students never need to log in.
// // Setup instructions:
// //   1. Go to console.cloud.google.com → New project
// //   2. Enable "Google Drive API"
// //   3. Create a Service Account (IAM & Admin → Service Accounts → Create)
// //   4. Create a JSON key for the service account → download it
// //   5. Create a folder in YOUR Google Drive → share it with the service account email
// //      (the email looks like: name@project-id.iam.gserviceaccount.com)
// //      Give it "Editor" access
// //   6. Copy the folder ID from the URL: drive.google.com/drive/folders/FOLDER_ID_HERE
// //   7. Paste the values below from your downloaded JSON key file
 
// const DRIVE_CONFIG = {
//   folderId:       "",   // from Drive folder URL
//   clientEmail:    "",     // from JSON key file
//   privateKey:     "" };
 
// async function uploadToDrive(filename, content) {
//   if (!DRIVE_CONFIG.folderId || DRIVE_CONFIG.folderId === "YOUR_GOOGLE_DRIVE_FOLDER_ID") {
//     throw new Error("Google Drive not configured — see DRIVE_CONFIG in background.js");
//   }
 
//   const token = await getServiceAccountToken();
 
//   // Multipart upload: metadata + file content in one request
//   const metadata = JSON.stringify({
//     name: filename,
//     parents: [DRIVE_CONFIG.folderId],
//     mimeType: "application/json"
//   });
 
//   const boundary = "study_upload_boundary";
//   const body = [
//     `--${boundary}`,
//     "Content-Type: application/json; charset=UTF-8",
//     "",
//     metadata,
//     `--${boundary}`,
//     "Content-Type: application/json",
//     "",
//     content,
//     `--${boundary}--`
//   ].join("\r\n");
 
//   const res = await fetch(
//     "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart",
//     {
//       method: "POST",
//       headers: {
//         "Authorization": `Bearer ${token}`,
//         "Content-Type": `multipart/related; boundary=${boundary}`
//       },
//       body
//     }
//   );
 
//   if (!res.ok) {
//     const err = await res.json().catch(() => ({}));
//     throw new Error(err?.error?.message || `Drive API error ${res.status}`);
//   }
 
//   const result = await res.json();
//   console.log("[Study] Uploaded to Drive:", result.id, filename);
//   return result;
// }
 
 
// async function getServiceAccountToken() {
//   // Build a JWT for the service account and exchange it for an access token.
//   // Google's OAuth2 service account flow — no user interaction needed.
 
//   const now    = Math.floor(Date.now() / 1000);
//   const header = { alg: "RS256", typ: "JWT" };
//   const claim  = {
//     iss:   DRIVE_CONFIG.clientEmail,
//     scope: "https://www.googleapis.com/auth/drive.file",
//     aud:   "https://oauth2.googleapis.com/token",
//     exp:   now + 3600,
//     iat:   now
//   };
 
//   const b64Header = btoa(JSON.stringify(header)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
//   const b64Claim  = btoa(JSON.stringify(claim)).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
//   const sigInput  = `${b64Header}.${b64Claim}`;
 
//   // Import the private key and sign
//   const keyData   = DRIVE_CONFIG.privateKey
//     .replace("-----BEGIN PRIVATE KEY-----", "")
//     .replace("-----END PRIVATE KEY-----", "")
//     .replace(/\n/g, "");
//   const keyBytes  = Uint8Array.from(atob(keyData), c => c.charCodeAt(0));
//   const cryptoKey = await crypto.subtle.importKey(
//     "pkcs8", keyBytes.buffer,
//     { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
//     false, ["sign"]
//   );
 
//   const encoder   = new TextEncoder();
//   const sigBytes  = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", cryptoKey, encoder.encode(sigInput));
//   const b64Sig    = btoa(String.fromCharCode(...new Uint8Array(sigBytes)))
//     .replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
 
//   const jwt = `${sigInput}.${b64Sig}`;
 
//   // Exchange JWT for access token
//   const res = await fetch("https://oauth2.googleapis.com/token", {
//     method: "POST",
//     headers: { "Content-Type": "application/x-www-form-urlencoded" },
//     body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`
//   });
 
//   if (!res.ok) {
//     const err = await res.json().catch(() => ({}));
//     throw new Error(err?.error_description || `Token error ${res.status}`);
//   }
 
//   const data = await res.json();
//   return data.access_token;
// }
 