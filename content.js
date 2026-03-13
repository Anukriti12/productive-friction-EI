// content.js
// Injected into every semanticscholar.org/reader/* page.
// Flow:
//   1. Show a setup modal asking for name + condition (once per paper)
//   2. Start logging scroll, section dwell, etc.
//   3. If friction condition: highlight claims, show EI panel on click
//   4. Show "End Session" button → saves + downloads JSON log

// ─── STATE ────────────────────────────────────────────────────────────────────
let SESSION = null;   // the data record, built in setupSession()
let scrollInterval = null;
let lastScrollY = 0;

// ─── ENTRY POINT ──────────────────────────────────────────────────────────────
// Wait for Semantic Reader to finish rendering, then show setup modal.
waitForReader().then(() => {
  showSetupModal();
});

function waitForReader() {
  return new Promise(resolve => {
    // Semantic Reader renders asynchronously — poll until paragraphs exist
    const check = setInterval(() => {
      const paras = document.querySelectorAll("p");
      if (paras.length > 2) {
        clearInterval(check);
        resolve();
      }
    }, 500);
    // Hard timeout after 8 seconds regardless
    setTimeout(() => { clearInterval(check); resolve(); }, 12000);
  });
}


// ─── SETUP MODAL ──────────────────────────────────────────────────────────────
// Shown once when the paper loads. Asks for name and condition.
function showSetupModal() {
  const overlay = el("div", "rs-overlay");
  const box = el("div", "rs-modal");

  box.innerHTML = `
    <div class="rs-modal-title">Reading Study</div>
    <div class="rs-modal-sub">Please fill in before you start reading.</div>

    <label class="rs-label">Your name</label>
    <input class="rs-input" id="rs-name" type="text" placeholder="e.g. Alex" autocomplete="off" />

    <label class="rs-label" style="margin-top:14px">Your assigned condition</label>
    <div class="rs-radio-group">
      <label class="rs-radio">
        <input type="radio" name="condition" value="baseline" />
        <span>Baseline</span>
      </label>
      <label class="rs-radio">
        <input type="radio" name="condition" value="frictionless" />
        <span>Frictionless</span>
      </label>
      <label class="rs-radio">
        <input type="radio" name="condition" value="friction" />
        <span>Productive Friction</span>
      </label>
    </div>

    <button class="rs-btn-primary" id="rs-start">Start Reading</button>
    <div class="rs-error" id="rs-error"></div>
  `;

  overlay.appendChild(box);
  document.body.appendChild(overlay);
  document.getElementById("rs-name").focus();

  document.getElementById("rs-start").addEventListener("click", () => {
    const name = document.getElementById("rs-name").value.trim();
    const conditionEl = document.querySelector('input[name="condition"]:checked');

    if (!name) {
      document.getElementById("rs-error").textContent = "Please enter your name.";
      return;
    }
    if (!conditionEl) {
      document.getElementById("rs-error").textContent = "Please select a condition.";
      return;
    }

    overlay.remove();
    setupSession(name, conditionEl.value);
  });
}


// ─── SESSION SETUP ────────────────────────────────────────────────────────────
function setupSession(name, condition) {
  const paperId = extractPaperId();
  const sessionId = name.replace(/\s+/g, "_") + "_" + Date.now();

  SESSION = {
    sessionId,
    participantName: name,
    condition,
    paperId,
    startTime: Date.now(),
    endTime: null,
    totalDurationSeconds: null,

    // Scroll behavior
    scrollLog: [],            // { t, y } every 2s
    backwardScrolls: [],      // { t, fromY, toY, distance }
    reReadingEvents: [],      // backward scrolls > 50% viewport height
    totalReReadingEvents: 0,

    // Section dwell
    sectionDwellTimes: {},    // { sectionLabel: { firstEnter, totalDwellMs } }

    // Claims identified by Claude (friction condition only)
    claimsIdentified: [],      // full claim strings, in order Claude returned them

    // EI prompts (friction condition only)
    elaborativePrompts: [],

    // Summary counts
    summary: {
      totalPromptsShown: 0,
      totalPromptsEngaged: 0,
      totalPromptsSkipped: 0,
      totalRevealed: 0,
    }
  };

  // Start behavioral logging
  startScrollLogging();
  startSectionTracking();
  addEndSessionButton();

  // Condition-specific setup
  if (condition === "baseline") {
    suppressFrictionlessUI();  // hide all Semantic Reader AI features, plain reading only
  } else if (condition === "friction") {
    suppressFrictionlessUI();  // hide Semantic Reader AI features, replace with EI
    runFrictionCondition();
  }
  // frictionless: Semantic Reader AI features stay fully visible as-is
}


// ─── SCROLL LOGGING ───────────────────────────────────────────────────────────
function startScrollLogging() {
  scrollInterval = setInterval(() => {
    const y = Math.round(window.scrollY);
    SESSION.scrollLog.push({ t: Date.now(), y });

    const delta = lastScrollY - y;
    if (delta > 50) {
      const ev = { t: Date.now(), fromY: Math.round(lastScrollY), toY: y, distance: Math.round(delta) };
      SESSION.backwardScrolls.push(ev);
      if (delta > window.innerHeight * 0.5) {
        SESSION.reReadingEvents.push(ev);
        SESSION.totalReReadingEvents++;
      }
    }
    lastScrollY = y;
  }, 2000);
}


// ─── SECTION DWELL TRACKING ───────────────────────────────────────────────────
function startSectionTracking() {
  setTimeout(() => {
    const headings = Array.from(document.querySelectorAll("h1, h2, h3"))
      .filter(h => h.textContent.trim().length > 2);
    if (!headings.length) return;

    const entryTimes = {};
    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        const label = entry.target.textContent.trim().slice(0, 60);
        if (entry.isIntersecting) {
          entryTimes[label] = Date.now();
          if (!SESSION.sectionDwellTimes[label])
            SESSION.sectionDwellTimes[label] = { firstEnter: Date.now(), totalDwellMs: 0 };
        } else if (entryTimes[label]) {
          SESSION.sectionDwellTimes[label].totalDwellMs += Date.now() - entryTimes[label];
          delete entryTimes[label];
        }
      });
    }, { threshold: 0.3 });

    headings.forEach(h => observer.observe(h));
  }, 2000);
}


// ─── FRICTION CONDITION ───────────────────────────────────────────────────────
// ─── SUPPRESS FRICTIONLESS UI (friction condition only) ──────────────────────
// Hides Semantic Reader's built-in AI features so friction participants
// don't have access to instant definitions, skimming highlights, etc.
function suppressFrictionlessUI() {
  // Inject a style block that hides specific Semantic Reader panels.
  // We use !important to override any inline styles.
  const style = document.createElement("style");
  style.id = "rs-suppress";
  style.textContent = `
    /* Right sidebar: Skimming Assist + Citation Cards panels */
    [class*="SidebarOverlay"],
    [class*="sidebar-overlay"],
    [class*="SkimmingAssist"],
    [class*="skimming-assist"],
    [class*="CitationCard"],
    [class*="citation-card"],
    [class*="PaperSidebar"],
    [class*="paper-sidebar"],
    [class*="reader-sidebar"],
    [class*="ReaderSidebar"],
    [data-test-id="sidebar"],
    [aria-label="Skimming Assist"],
    [aria-label="Citation Cards"] {
      display: none !important;
    }

    /* Left/right margin arrow flags: Goal / Method / Result / Finding */
    .reader__skimming_arrow-flag,
    [class*="arrow-flag"],
    [class*="skimming_arrow"],
    [data-heap-id*="skimming_page_flag"] {
      display: none !important;
    }

    /* Skimming highlight boxes overlaid on paper text */
    .reader__skimming-box,
    [class*="skimming-box"],
    [skimming-box-id] {
      display: none !important;
    }

    /* Right sidebar panels — exact class from DOM: reader__widget-panel */
    .reader__widget-panel,
    [class*="widget-panel"],
    [class*="SkimmingAssist"],
    [class*="skimming-assist"],
    [class*="CitationCard"],
    [class*="citation-card"],
    [class*="citation_card"] {
      display: none !important;
    }

    /* Citation bounding boxes overlaid on paper */
    .reader__citation_bounding-box,
    [class*="citation_bounding-box"],
    [class*="citation-bounding"] {
      display: none !important;
    }

    /* Top toolbar skimming buttons */
    [aria-label*="Skimming"],
    [aria-label*="skimming"],
    button[class*="skim"],
    button[class*="Skim"] {
      display: none !important;
    }
  `;
  document.head.appendChild(style);

  // MutationObserver — aggressively hide any UI elements that mount or change dynamically
  const observer = new MutationObserver(() => {
    // Hide the right-side widget panel (Skimming Assist, Citation Cards)
    document.querySelectorAll('[class*="widget-panel"]').forEach(el => {
      el.style.setProperty("display", "none", "important");
    });
    // Hide skimming arrow flags on left/right margins
    document.querySelectorAll('[class*="skimming_arrow"], [class*="arrow-flag"], [skimming-snippet-id]').forEach(el => {
      el.style.setProperty("display", "none", "important");
    });
    // Hide skimming highlight boxes on paper text
    document.querySelectorAll('[class*="skimming-box"], [skimming-box-id]').forEach(el => {
      el.style.setProperty("display", "none", "important");
    });
    // Hide citation bounding boxes
    document.querySelectorAll('[class*="citation_bounding"], [class*="citation-bounding"]').forEach(el => {
      el.style.setProperty("display", "none", "important");
    });
    // Remove the Skimming Assist and Citation Cards buttons from top toolbar
    document.querySelectorAll('button, [role="button"]').forEach(btn => {
      const txt = btn.textContent?.trim() || "";
      const label = btn.getAttribute("aria-label") || "";
      if (txt.includes("Skimming") || txt.includes("Citation") || label.includes("Skimming") || label.includes("Citation")) {
        btn.style.setProperty("display", "none", "important");
      }
    });
  });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style"] });

  // Run once immediately too
  observer.takeRecords();
  document.querySelectorAll('[class*="widget-panel"], [class*="skimming_arrow"], [class*="arrow-flag"], [skimming-snippet-id], [class*="skimming-box"], [skimming-box-id], [class*="citation_bounding"]').forEach(el => {
    el.style.setProperty("display", "none", "important");
  });

  console.log("[Study] Semantic Reader AI features suppressed (baseline or friction condition)");
}


function runFrictionCondition() {
  const { paperText } = extractText();
  if (!paperText || paperText.length < 300) {
    showToast("Not enough text found on page.", true);
    return;
  }

  console.log("[Study] paperText length:", paperText.length);
  showToast("Analyzing paper… this takes ~10 seconds");

  chrome.runtime.sendMessage({ type: "identifyClaims", paperText }, response => {
    hideToast();
    if (!response?.ok) {
      showToast("Error finding claims: " + (response?.error || "unknown"), true);
      return;
    }

    // Save identified claims to session record
    SESSION.claimsIdentified = response.claims;

    let count = 0;
    response.claims.forEach((claim, idx) => {
      if (highlightClaim(claim, idx)) count++;
    });

    showToast(`${count} claims highlighted — click any to engage`, false, 4000);
  });
}

// ─── TEXT EXTRACTION ──────────────────────────────────────────────────────────
// Goal: get ONLY the paper body text, not Semantic Reader UI chrome.
// From the DOM we know the paper content lives inside .pdf-reader__overlay divs.
// We collect all text nodes from those overlays, filter out UI noise, and
// deduplicate to produce clean paper text to send to Claude.
function extractText() {
  // Semantic Reader class names from DOM inspection:
  // Pages: .pdf-reader__overlay (one per page)
  // Skimming overlays to skip: .reader__skimming-box, .reader__arrow-flag, .reader__citation_bounding-box

  const skipClasses = [
    "skimming-box", "skimming_arrow", "arrow-flag",
    "citation_bounding-box", "citation-bounding",
    "widget-panel", "rs-claim"
  ];

  function shouldSkip(el) {
    if (!el || !el.className) return false;
    const cls = typeof el.className === "string" ? el.className : "";
    return skipClasses.some(s => cls.includes(s));
  }

  function collectTextFromContainer(container) {
    const chunks = [];
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      let el = node.parentElement;
      let skip = false;
      while (el && el !== container) {
        if (shouldSkip(el)) { skip = true; break; }
        el = el.parentElement;
      }
      if (skip) continue;
      const txt = node.textContent.trim();
      if (txt.length > 3) chunks.push(txt);
    }
    return chunks;
  }

  // Try selectors from most to least specific, using what we see in the actual DOM
  const containerSelectors = [
    ".pdf-reader__overlay",           // one div per page — most precise
    ".reader__page-list",             // whole page list
    ".react-pdf__Document",           // react-pdf root
    "[class*='reader_main']",         // reader_main wrapper
    "[class*='app-page_content']",    // outermost app content
  ];

  let allChunks = [];
  let foundSelector = null;

  for (const sel of containerSelectors) {
    const containers = Array.from(document.querySelectorAll(sel));
    if (!containers.length) continue;

    const chunks = [];
    containers.forEach(c => chunks.push(...collectTextFromContainer(c)));

    // Filter out very short chunks and deduplicate
    const seen = new Set();
    const clean = chunks.filter(c => {
      if (c.length < 10 || seen.has(c)) return false;
      seen.add(c);
      return true;
    });

    console.log("[Study] Selector", sel, "->", containers.length, "containers,", clean.length, "chunks,", clean.join(" ").length, "chars");

    // Accept if we got a reasonable amount of real text (> 1000 chars, < 500k chars)
    const joined = clean.join(" ");
    if (joined.length > 1000 && joined.length < 500000) {
      allChunks = clean;
      foundSelector = sel;
      break;
    }
  }

  if (!allChunks.length) {
    // Last resort fallback — use innerText of entire body but warn
    console.warn("[Study] WARNING: using full body text — Claude may hallucinate. Try reloading.");
    return { paperText: (document.body.innerText || "").slice(0, 12000), paragraphs: [] };
  }

  const paperText = allChunks.join(" ");
  console.log("[Study] Using selector:", foundSelector, "| paperText:", paperText.length, "chars");
  return { paperText: paperText.slice(0, 15000), paragraphs: [] };
}


// ─── CLAIM HIGHLIGHTING ───────────────────────────────────────────────────────
// Semantic Reader splits each word into its own <span> with its own text node.
// Searching individual text nodes for multi-word probes always fails.
//
// CORRECT APPROACH:
//   1. Search each paragraph's full .textContent (which joins all child text nodes)
//   2. Once we find the paragraph + character offset, walk its text nodes
//      accumulating lengths to find exactly which node(s) to split
//   3. Insert the <mark> at that precise character position

function highlightClaim(claimText, claimIdx) {
  // Extract first 3 words as search probe — short enough to survive span-splitting
  const words = claimText.trim().split(/\s+/);
  const probes = [
    words.slice(0, 5).join(" "),
    words.slice(0, 4).join(" "),
    words.slice(0, 3).join(" "),
  ];

  for (const probe of probes) {
    if (probe.length < 6) continue;

    // Walk every text node in the document
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      // Skip script/style/our own marks
      const tag = node.parentElement?.tagName?.toLowerCase();
      if (tag === "script" || tag === "style" || tag === "mark") continue;

      const txt = node.textContent;
      const i = txt.indexOf(probe);
      if (i === -1) continue;

      // Found a text node containing the probe — insert mark here
      console.log("[Study] Found probe \"" + probe.slice(0,20) + "\" in node:", txt.slice(Math.max(0,i-10), i+30));
      if (insertMark(node, i, probe.length, claimText, claimIdx)) return true;
    }
  }

  console.log("[Study] FAILED to highlight:", claimText.slice(0, 60));
  return false;
}

function insertMark(textNode, startOffset, matchLength, claimText, claimIdx) {
  try {
    const parent = textNode.parentNode;
    if (!parent || !document.body.contains(textNode)) return false;

    // Split the text node at the start offset, then insert the mark before the second half.
    // This is the most reliable approach — no surroundContents, no range spanning issues.
    const preview = claimText.trim().split(/\s+/).slice(0, 6).join(" ");

    // splitText(offset) splits textNode in place:
    // textNode now holds text[0..offset], afterNode holds text[offset..]
    const afterNode = textNode.splitText(startOffset);

    const mark         = document.createElement("mark");
    mark.className     = "rs-claim";
    mark.dataset.claim = claimText;
    mark.dataset.idx   = String(claimIdx);
    mark.textContent   = preview + " …";
    mark.title         = "Click to engage with this claim";
    mark.addEventListener("click", () => openEIPanel(mark));

    // Insert mark between the two halves of the original text node
    parent.insertBefore(mark, afterNode);
    return true;
  } catch(e) {
    console.log("[Study] insertMark error:", e.message);
    return false;
  }
}

// // ─── TEXT EXTRACTION ──────────────────────────────────────────────────────────
// // Goal: get ONLY the paper body text, not Semantic Reader UI chrome.
// // From the DOM we know the paper content lives inside .pdf-reader__overlay divs.
// // We collect all text nodes from those overlays, filter out UI noise, and
// // deduplicate to produce clean paper text to send to Claude.
// function extractText() {
//   // Semantic Reader renders PDFs as positioned spans inside .pdf-reader__overlay divs.
//   // Each span holds one word or character. We collect all text nodes from these overlays,
//   // skip UI overlay elements, then deduplicate and size-filter.

//   const skipClasses = [
//     "skimming-box", "skimming_arrow", "arrow-flag",
//     "citation_bounding", "widget-panel", "rs-claim",
//     "reader__navigation", "reader__toolbar"
//   ];

//   function isUIElement(el) {
//     if (!el || !el.className) return false;
//     const cls = typeof el.className === "string" ? el.className : (el.className.baseVal || "");
//     return skipClasses.some(s => cls.includes(s));
//   }

//   // Collect all text from a container, walking text nodes and skipping UI children
//   function getText(container) {
//     const words = [];
//     const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
//     let node;
//     while ((node = walker.nextNode())) {
//       // Skip if any ancestor between node and container is a UI element
//       let el = node.parentElement;
//       let skip = false;
//       while (el && el !== container) {
//         if (isUIElement(el)) { skip = true; break; }
//         el = el.parentElement;
//       }
//       if (!skip) {
//         const t = node.textContent; // don't trim — spaces matter for joining words
//         if (t && t.trim().length > 0) words.push(t);
//       }
//     }
//     return words.join("");
//   }

//   // .pdf-reader__overlay: one per page, contains the actual PDF text spans
//   const overlays = Array.from(document.querySelectorAll(".pdf-reader__overlay"));
//   console.log("[Study] Found", overlays.length, ".pdf-reader__overlay elements");

//   if (overlays.length > 0) {
//     // Collect text page by page, join with newlines
//     const pages = overlays.map(o => getText(o).replace(/\s+/g, " ").trim()).filter(t => t.length > 50);
//     const paperText = pages.join("\n\n");
//     console.log("[Study] Extracted", pages.length, "pages,", paperText.length, "chars from overlays");
//     if (paperText.length > 500) {
//       return { paperText: paperText.slice(0, 20000) };
//     }
//   }

//   // Fallback: grab paragraphs from the whole document, but filter aggressively
//   // to only keep lines that look like academic prose (long, sentence-like)
//   const allText = [];
//   const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
//   let node;
//   while ((node = walker.nextNode())) {
//     let el = node.parentElement;
//     let skip = false;
//     while (el) {
//       if (isUIElement(el)) { skip = true; break; }
//       if (el === document.body) break;
//       el = el.parentElement;
//     }
//     if (!skip) {
//       const t = node.textContent.trim();
//       // Only keep chunks that look like real prose: long, contain spaces, not a URL
//       if (t.length > 40 && t.includes(" ") && !t.includes("://") && !t.includes("@")) {
//         allText.push(t);
//       }
//     }
//   }

//   // Deduplicate and join
//   const seen = new Set();
//   const clean = allText.filter(t => { if (seen.has(t)) return false; seen.add(t); return true; });
//   const paperText = clean.join(" ").slice(0, 20000);
//   console.log("[Study] Fallback: extracted", paperText.length, "chars from", clean.length, "chunks");
//   return { paperText };
// }


// // ─── CLAIM HIGHLIGHTING ───────────────────────────────────────────────────────
// // Semantic Reader splits each word into its own <span> with its own text node.
// // Searching individual text nodes for multi-word probes always fails.
// //
// // CORRECT APPROACH:
// //   1. Search each paragraph's full .textContent (which joins all child text nodes)
// //   2. Once we find the paragraph + character offset, walk its text nodes
// //      accumulating lengths to find exactly which node(s) to split
// //   3. Insert the <mark> at that precise character position

// function highlightClaim(claimText, claimIdx) {
//   // Semantic Reader renders each word (sometimes each character) in its own <span>.
//   // We cannot find multi-word probes in individual text nodes.
//   //
//   // Strategy: find the .pdf-reader__overlay that contains this claim text
//   // (by joining its full textContent), then insert the mark at the first
//   // <span> whose text matches the first word of the claim.

//   const words       = claimText.trim().split(/\s+/);
//   const firstWord   = words[0];
//   const secondWord  = words[1] || "";
//   const preview     = words.slice(0, 6).join(" ") + " …";

//   // Search all overlays (one per page)
//   const overlays = Array.from(document.querySelectorAll(".pdf-reader__overlay"));
//   // Also search the whole body as fallback
//   const containers = overlays.length ? overlays : [document.body];

//   for (const container of containers) {
//     // Does this container even have the claim text?
//     const fullText = container.textContent.replace(/\s+/g, " ");
//     if (!fullText.includes(firstWord)) continue;
//     if (secondWord && !fullText.includes(secondWord)) continue;

//     // Find the first text node whose content starts with or contains the first word
//     const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
//     let node;
//     while ((node = walker.nextNode())) {
//       const tag = node.parentElement?.tagName?.toLowerCase();
//       if (tag === "script" || tag === "style" || tag === "mark") continue;

//       const txt = node.textContent.trim();
//       if (txt === firstWord || txt.startsWith(firstWord) || (txt.includes(firstWord) && txt.length < firstWord.length + 10)) {
//         // Found the span containing the first word — insert mark before it
//         const parent = node.parentElement;
//         if (!parent || !document.body.contains(parent)) continue;

//         try {
//           const mark         = document.createElement("mark");
//           mark.className     = "rs-claim";
//           mark.dataset.claim = claimText;
//           mark.dataset.idx   = String(claimIdx);
//           mark.textContent   = preview;
//           mark.title         = "Click to engage with this claim";
//           mark.addEventListener("click", () => openEIPanel(mark));
//           parent.parentNode.insertBefore(mark, parent);
//           console.log("[Study] Highlighted claim", claimIdx, "at word:", firstWord);
//           return true;
//         } catch(e) {
//           console.log("[Study] insertMark error:", e.message);
//           continue;
//         }
//       }
//     }
//   }

//   console.log("[Study] FAILED to highlight:", claimText.slice(0, 60));
//   return false;
// }


// ─── ELABORATIVE INTERROGATION PANEL ─────────────────────────────────────────
function openEIPanel(markEl) {
  if (document.getElementById("rs-panel")) return; // one at a time

  const claimText = markEl.dataset.claim;
  const claimIdx  = parseInt(markEl.dataset.idx);
  const context   = (markEl.closest("p, div") || markEl).textContent.slice(0, 500);

  markEl.classList.add("rs-claim--active");

  // ── Log: prompt opened
  const promptRecord = {
    claimIdx,
    claimText,
    panelOpenTime:     Date.now(),
    firstKeypressTime: null,
    revealClickTime:   null,
    panelCloseTime:    null,
    latencyToEngageMs: null,
    writingDurationMs: null,
    expertReadTimeMs:  null,
    userResponse:      "",
    responseChars:     0,
    responseWords:     0,
    skipped:           false,
    revealed:          false,
  };
  SESSION.elaborativePrompts.push(promptRecord);
  SESSION.summary.totalPromptsShown++;
  const pIdx = SESSION.elaborativePrompts.length - 1;

  // Build panel
  const panel = document.createElement("div");
  panel.id = "rs-panel";
  panel.innerHTML = `
    <div class="rs-panel-header">
      <span class="rs-panel-icon">🔍</span>
      <span class="rs-panel-title">Elaborative Interrogation</span>
      <button class="rs-panel-close" title="Close">✕</button>
    </div>
    <div class="rs-panel-claim-label">THE CLAIM</div>
    <div class="rs-panel-claim">${claimText}</div>
    <div class="rs-panel-question">
      Why is this true? How does it connect to what you already know?
    </div>
    <textarea class="rs-panel-textarea" id="rs-response"
      placeholder="Write your explanation here before seeing the expert answer…"
      rows="5"></textarea>
    <div class="rs-panel-row">
      <button class="rs-btn-reveal" id="rs-reveal" disabled>Reveal Expert Answer</button>
      <span class="rs-char-count" id="rs-chars">0 characters</span>
    </div>
    <div id="rs-expert-section" style="display:none">
      <div class="rs-expert-label">EXPERT EXPLANATION</div>
      <div class="rs-expert-text" id="rs-expert-text">Loading…</div>
    </div>
    <button class="rs-btn-done" id="rs-done">Done — Continue Reading</button>
  `;
  document.body.appendChild(panel);

  const textarea  = document.getElementById("rs-response");
  const revealBtn = document.getElementById("rs-reveal");
  const charSpan  = document.getElementById("rs-chars");
  let firstKey    = false;
  let revealed    = false;

  textarea.addEventListener("keydown", () => {
    if (!firstKey) {
      firstKey = true;
      promptRecord.firstKeypressTime = Date.now();
      promptRecord.latencyToEngageMs = promptRecord.firstKeypressTime - promptRecord.panelOpenTime;
    }
  });

  textarea.addEventListener("input", () => {
    const len = textarea.value.trim().length;
    charSpan.textContent   = `${len} characters`;
    revealBtn.disabled     = len < 20;
  });

  revealBtn.addEventListener("click", () => {
    revealed = true;
    promptRecord.revealClickTime = Date.now();
    promptRecord.revealed        = true;
    promptRecord.userResponse    = textarea.value;
    promptRecord.responseChars   = textarea.value.length;
    promptRecord.responseWords   = textarea.value.trim().split(/\s+/).filter(Boolean).length;
    if (promptRecord.firstKeypressTime)
      promptRecord.writingDurationMs = promptRecord.revealClickTime - promptRecord.firstKeypressTime;
    SESSION.summary.totalRevealed++;

    revealBtn.disabled     = true;
    revealBtn.textContent  = "Loading…";
    document.getElementById("rs-expert-section").style.display = "block";

    chrome.runtime.sendMessage({ type: "getExpertAnswer", claim: claimText, context }, res => {
      document.getElementById("rs-expert-text").textContent =
        res?.ok ? res.answer : "Error: " + (res?.error || "unknown");
      revealBtn.textContent = "Expert Answer Revealed";
    });
  });

  function close() {
    promptRecord.panelCloseTime = Date.now();
    if (revealed) {
      promptRecord.expertReadTimeMs = promptRecord.panelCloseTime - promptRecord.revealClickTime;
      SESSION.summary.totalPromptsEngaged++;
    } else if (textarea.value.trim().length < 20) {
      promptRecord.skipped = true;
      SESSION.summary.totalPromptsSkipped++;
    } else {
      SESSION.summary.totalPromptsEngaged++;
      promptRecord.userResponse  = textarea.value;
      promptRecord.responseChars = textarea.value.length;
      promptRecord.responseWords = textarea.value.trim().split(/\s+/).filter(Boolean).length;
    }
    panel.remove();
    markEl.classList.remove("rs-claim--active");
    markEl.classList.add("rs-claim--done");
  }

  panel.querySelector(".rs-panel-close").addEventListener("click", close);
  document.getElementById("rs-done").addEventListener("click", close);
  textarea.focus();
}


// ─── END SESSION BUTTON ───────────────────────────────────────────────────────
// function addEndSessionButton() {
//   const btn = document.createElement("button");
//   btn.className   = "rs-end-btn";
//   btn.textContent = "End Reading Session";
//   btn.addEventListener("click", async () => {
//     btn.disabled    = true;
//     btn.textContent = "Saving…";

//     SESSION.endTime             = Date.now();
//     SESSION.totalDurationSeconds = Math.round((SESSION.endTime - SESSION.startTime) / 1000);

//     clearInterval(scrollInterval);

//     // Save to chrome storage
//     await chrome.storage.local.set({ [SESSION.sessionId]: SESSION });

//     // Download JSON
//     const blob = new Blob([JSON.stringify(SESSION, null, 2)], { type: "application/json" });
//     const url  = URL.createObjectURL(blob);
//     const a    = document.createElement("a");
//     a.href     = url;
//     a.download = `${SESSION.sessionId}.json`;
//     a.click();
//     URL.revokeObjectURL(url);

//     btn.textContent = "Session saved ✓";
//   });
//   document.body.appendChild(btn);
// }
// ─── END SESSION BUTTON ───────────────────────────────────────────────────────
function addEndSessionButton() {
  const btn = document.createElement("button");
  btn.className   = "rs-end-btn";
  btn.textContent = "End Reading Session";
  btn.addEventListener("click", async () => {
    btn.disabled    = true;
    btn.textContent = "Saving…";
 
    SESSION.endTime              = Date.now();
    SESSION.totalDurationSeconds = Math.round((SESSION.endTime - SESSION.startTime) / 1000);
    clearInterval(scrollInterval);
 
    const filename = `${SESSION.sessionId}.json`;
    const jsonStr  = JSON.stringify(SESSION, null, 2);
 
    // ── 1. Always download to device as a backup
    const blob = new Blob([jsonStr], { type: "application/json" });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement("a");
    a.href     = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
 
    // ── 2. Also upload to Google Drive via background.js
    btn.textContent = "Uploading…";
    chrome.runtime.sendMessage(
      { type: "uploadToDrive", filename, content: jsonStr },
      response => {
        if (response?.ok) {
          btn.textContent = "Saved";
          btn.style.background = "#059669";
        } else {
          // Upload failed — device download already happened, so data is safe
          btn.textContent = "Saved";
          btn.style.background = "#b45309";
          console.error("[Study] Drive upload failed:", response?.error);
        }
      }
    );
  });
  document.body.appendChild(btn);
}

// ─── TOAST NOTIFICATION ───────────────────────────────────────────────────────
let toastTimeout = null;
function showToast(msg, isError = false, autoDismiss = 0) {
  hideToast();
  const t = document.createElement("div");
  t.id = "rs-toast";
  t.textContent = msg;
  if (isError) t.classList.add("rs-toast--error");
  document.body.appendChild(t);
  if (autoDismiss) toastTimeout = setTimeout(hideToast, autoDismiss);
}
function hideToast() {
  clearTimeout(toastTimeout);
  document.getElementById("rs-toast")?.remove();
}


// ─── HELPERS ──────────────────────────────────────────────────────────────────
function el(tag, cls) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
}

function extractPaperId() {
  const m = window.location.pathname.match(/reader\/([^/?#]+)/i);
  return m ? m[1] : "unknown";
}

// // content.js
// // Injected into every semanticscholar.org/reader/* page.
// // Flow:
// //   1. Show a setup modal asking for name + condition (once per paper)
// //   2. Start logging scroll, section dwell, etc.
// //   3. If friction condition: highlight claims, show EI panel on click
// //   4. Show "End Session" button → saves + downloads JSON log

// // ─── STATE ────────────────────────────────────────────────────────────────────
// let SESSION = null;   // the data record, built in setupSession()
// let scrollInterval = null;
// let lastScrollY = 0;

// // ─── ENTRY POINT ──────────────────────────────────────────────────────────────
// // Wait for Semantic Reader to finish rendering, then show setup modal.
// waitForReader().then(() => {
//   showSetupModal();
// });

// function waitForReader() {
//   return new Promise(resolve => {
//     // Semantic Reader renders asynchronously — poll until paragraphs exist
//     const check = setInterval(() => {
//       const paras = document.querySelectorAll("p");
//       if (paras.length > 2) {
//         clearInterval(check);
//         resolve();
//       }
//     }, 500);
//     // Hard timeout after 8 seconds regardless
//     setTimeout(() => { clearInterval(check); resolve(); }, 12000);
//   });
// }


// // ─── SETUP MODAL ──────────────────────────────────────────────────────────────
// // Shown once when the paper loads. Asks for name and condition.
// function showSetupModal() {
//   const overlay = el("div", "rs-overlay");
//   const box = el("div", "rs-modal");

//   box.innerHTML = `
//     <div class="rs-modal-title">Reading Study</div>
//     <div class="rs-modal-sub">Please fill in before you start reading.</div>

//     <label class="rs-label">Your name</label>
//     <input class="rs-input" id="rs-name" type="text" placeholder="e.g. Alex" autocomplete="off" />

//     <label class="rs-label" style="margin-top:14px">Your assigned condition</label>
//     <div class="rs-radio-group">
//       <label class="rs-radio">
//         <input type="radio" name="condition" value="frictionless" />
//         <span>Frictionless</span>
//       </label>
//       <label class="rs-radio">
//         <input type="radio" name="condition" value="friction" />
//         <span>Productive Friction</span>
//       </label>
//     </div>

//     <button class="rs-btn-primary" id="rs-start">Start Reading</button>
//     <div class="rs-error" id="rs-error"></div>
//   `;

//   overlay.appendChild(box);
//   document.body.appendChild(overlay);
//   document.getElementById("rs-name").focus();

//   document.getElementById("rs-start").addEventListener("click", () => {
//     const name = document.getElementById("rs-name").value.trim();
//     const conditionEl = document.querySelector('input[name="condition"]:checked');

//     if (!name) {
//       document.getElementById("rs-error").textContent = "Please enter your name.";
//       return;
//     }
//     if (!conditionEl) {
//       document.getElementById("rs-error").textContent = "Please select a condition.";
//       return;
//     }

//     overlay.remove();
//     setupSession(name, conditionEl.value);
//   });
// }


// // ─── SESSION SETUP ────────────────────────────────────────────────────────────
// function setupSession(name, condition) {
//   const paperId = extractPaperId();
//   const sessionId = name.replace(/\s+/g, "_") + "_" + Date.now();

//   SESSION = {
//     sessionId,
//     participantName: name,
//     condition,
//     paperId,
//     startTime: Date.now(),
//     endTime: null,
//     totalDurationSeconds: null,

//     // Scroll behavior
//     scrollLog: [],            // { t, y } every 2s
//     backwardScrolls: [],      // { t, fromY, toY, distance }
//     reReadingEvents: [],      // backward scrolls > 50% viewport height
//     totalReReadingEvents: 0,

//     // Section dwell
//     sectionDwellTimes: {},    // { sectionLabel: { firstEnter, totalDwellMs } }

//     // Claims identified by Claude (friction condition only)
//     claimsIdentified: [],      // full claim strings, in order Claude returned them

//     // EI prompts (friction condition only)
//     elaborativePrompts: [],

//     // Summary counts
//     summary: {
//       totalPromptsShown: 0,
//       totalPromptsEngaged: 0,
//       totalPromptsSkipped: 0,
//       totalRevealed: 0,
//     }
//   };

//   // Start behavioral logging
//   startScrollLogging();
//   startSectionTracking();
//   addEndSessionButton();

//   // Condition-specific setup
//   if (condition === "friction") {
//     suppressFrictionlessUI();  // hide Semantic Reader AI features
//     runFrictionCondition();
//   }
//   // frictionless condition: Semantic Reader AI features stay visible as-is
// }


// // ─── SCROLL LOGGING ───────────────────────────────────────────────────────────
// function startScrollLogging() {
//   scrollInterval = setInterval(() => {
//     const y = Math.round(window.scrollY);
//     SESSION.scrollLog.push({ t: Date.now(), y });

//     const delta = lastScrollY - y;
//     if (delta > 50) {
//       const ev = { t: Date.now(), fromY: Math.round(lastScrollY), toY: y, distance: Math.round(delta) };
//       SESSION.backwardScrolls.push(ev);
//       if (delta > window.innerHeight * 0.5) {
//         SESSION.reReadingEvents.push(ev);
//         SESSION.totalReReadingEvents++;
//       }
//     }
//     lastScrollY = y;
//   }, 2000);
// }


// // ─── SECTION DWELL TRACKING ───────────────────────────────────────────────────
// function startSectionTracking() {
//   setTimeout(() => {
//     const headings = Array.from(document.querySelectorAll("h1, h2, h3"))
//       .filter(h => h.textContent.trim().length > 2);
//     if (!headings.length) return;

//     const entryTimes = {};
//     const observer = new IntersectionObserver(entries => {
//       entries.forEach(entry => {
//         const label = entry.target.textContent.trim().slice(0, 60);
//         if (entry.isIntersecting) {
//           entryTimes[label] = Date.now();
//           if (!SESSION.sectionDwellTimes[label])
//             SESSION.sectionDwellTimes[label] = { firstEnter: Date.now(), totalDwellMs: 0 };
//         } else if (entryTimes[label]) {
//           SESSION.sectionDwellTimes[label].totalDwellMs += Date.now() - entryTimes[label];
//           delete entryTimes[label];
//         }
//       });
//     }, { threshold: 0.3 });

//     headings.forEach(h => observer.observe(h));
//   }, 2000);
// }


// // ─── FRICTION CONDITION ───────────────────────────────────────────────────────
// // ─── SUPPRESS FRICTIONLESS UI (friction condition only) ──────────────────────
// // Hides Semantic Reader's built-in AI features so friction participants
// // don't have access to instant definitions, skimming highlights, etc.
// function suppressFrictionlessUI() {
//   // Inject a style block that hides specific Semantic Reader panels.
//   // We use !important to override any inline styles.
//   const style = document.createElement("style");
//   style.id = "rs-suppress";
//   style.textContent = `
//     /* Right sidebar: Skimming Assist + Citation Cards panels */
//     [class*="SidebarOverlay"],
//     [class*="sidebar-overlay"],
//     [class*="SkimmingAssist"],
//     [class*="skimming-assist"],
//     [class*="CitationCard"],
//     [class*="citation-card"],
//     [class*="PaperSidebar"],
//     [class*="paper-sidebar"],
//     [class*="reader-sidebar"],
//     [class*="ReaderSidebar"],
//     [data-test-id="sidebar"],
//     [aria-label="Skimming Assist"],
//     [aria-label="Citation Cards"] {
//       display: none !important;
//     }

//     /* Left/right margin arrow flags: Goal / Method / Result / Finding */
//     .reader__skimming_arrow-flag,
//     [class*="arrow-flag"],
//     [class*="skimming_arrow"],
//     [data-heap-id*="skimming_page_flag"] {
//       display: none !important;
//     }

//     /* Skimming highlight boxes overlaid on paper text */
//     .reader__skimming-box,
//     [class*="skimming-box"],
//     [skimming-box-id] {
//       display: none !important;
//     }

//     /* Right sidebar panels — exact class from DOM: reader__widget-panel */
//     .reader__widget-panel,
//     [class*="widget-panel"],
//     [class*="SkimmingAssist"],
//     [class*="skimming-assist"],
//     [class*="CitationCard"],
//     [class*="citation-card"],
//     [class*="citation_card"] {
//       display: none !important;
//     }

//     /* Citation bounding boxes overlaid on paper */
//     .reader__citation_bounding-box,
//     [class*="citation_bounding-box"],
//     [class*="citation-bounding"] {
//       display: none !important;
//     }

//     /* Top toolbar skimming buttons */
//     [aria-label*="Skimming"],
//     [aria-label*="skimming"],
//     button[class*="skim"],
//     button[class*="Skim"] {
//       display: none !important;
//     }
//   `;
//   document.head.appendChild(style);

//   // MutationObserver — aggressively hide any UI elements that mount or change dynamically
//   const observer = new MutationObserver(() => {
//     // Hide the right-side widget panel (Skimming Assist, Citation Cards)
//     document.querySelectorAll('[class*="widget-panel"]').forEach(el => {
//       el.style.setProperty("display", "none", "important");
//     });
//     // Hide skimming arrow flags on left/right margins
//     document.querySelectorAll('[class*="skimming_arrow"], [class*="arrow-flag"], [skimming-snippet-id]').forEach(el => {
//       el.style.setProperty("display", "none", "important");
//     });
//     // Hide skimming highlight boxes on paper text
//     document.querySelectorAll('[class*="skimming-box"], [skimming-box-id]').forEach(el => {
//       el.style.setProperty("display", "none", "important");
//     });
//     // Hide citation bounding boxes
//     document.querySelectorAll('[class*="citation_bounding"], [class*="citation-bounding"]').forEach(el => {
//       el.style.setProperty("display", "none", "important");
//     });
//     // Remove the Skimming Assist and Citation Cards buttons from top toolbar
//     document.querySelectorAll('button, [role="button"]').forEach(btn => {
//       const txt = btn.textContent?.trim() || "";
//       const label = btn.getAttribute("aria-label") || "";
//       if (txt.includes("Skimming") || txt.includes("Citation") || label.includes("Skimming") || label.includes("Citation")) {
//         btn.style.setProperty("display", "none", "important");
//       }
//     });
//   });
//   observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style"] });

//   // Run once immediately too
//   observer.takeRecords();
//   document.querySelectorAll('[class*="widget-panel"], [class*="skimming_arrow"], [class*="arrow-flag"], [skimming-snippet-id], [class*="skimming-box"], [skimming-box-id], [class*="citation_bounding"]').forEach(el => {
//     el.style.setProperty("display", "none", "important");
//   });

//   console.log("[Study] Frictionless UI suppressed for friction condition");
// }


// function runFrictionCondition() {
//   const { paperText, paragraphs } = extractText();
//   if (!paperText || paperText.length < 300) {
//     showToast("Not enough text found on page.", true);
//     return;
//   }

//   console.log("[Study] paperText length:", paperText.length, "| paragraphs:", paragraphs.length);
//   showToast("Analyzing paper… this takes ~10 seconds");

//   chrome.runtime.sendMessage({ type: "identifyClaims", paperText }, response => {
//     hideToast();
//     if (!response?.ok) {
//       showToast("Error finding claims: " + (response?.error || "unknown"), true);
//       return;
//     }

//     // Save identified claims to session record
//     SESSION.claimsIdentified = response.claims;

//     let count = 0;
//     response.claims.forEach((claim, idx) => {
//       if (highlightClaim(claim, idx)) count++;
//     });

//     showToast(`${count} claims highlighted — click any to engage`, false, 4000);
//   });
// }


// // ─── TEXT EXTRACTION ──────────────────────────────────────────────────────────
// // Goal: get ONLY the paper body text, not Semantic Reader UI chrome.
// // From the DOM we know the paper content lives inside .pdf-reader__overlay divs.
// // We collect all text nodes from those overlays, filter out UI noise, and
// // deduplicate to produce clean paper text to send to Claude.
// function extractText() {
//   // Semantic Reader class names from DOM inspection:
//   // Pages: .pdf-reader__overlay (one per page)
//   // Skimming overlays to skip: .reader__skimming-box, .reader__arrow-flag, .reader__citation_bounding-box

//   const skipClasses = [
//     "skimming-box", "skimming_arrow", "arrow-flag",
//     "citation_bounding-box", "citation-bounding",
//     "widget-panel", "rs-claim"
//   ];

//   function shouldSkip(el) {
//     if (!el || !el.className) return false;
//     const cls = typeof el.className === "string" ? el.className : "";
//     return skipClasses.some(s => cls.includes(s));
//   }

//   function collectTextFromContainer(container) {
//     const chunks = [];
//     const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
//     let node;
//     while ((node = walker.nextNode())) {
//       let el = node.parentElement;
//       let skip = false;
//       while (el && el !== container) {
//         if (shouldSkip(el)) { skip = true; break; }
//         el = el.parentElement;
//       }
//       if (skip) continue;
//       const txt = node.textContent.trim();
//       if (txt.length > 3) chunks.push(txt);
//     }
//     return chunks;
//   }

//   // Try selectors from most to least specific, using what we see in the actual DOM
//   const containerSelectors = [
//     ".pdf-reader__overlay",           // one div per page — most precise
//     ".reader__page-list",             // whole page list
//     ".react-pdf__Document",           // react-pdf root
//     "[class*='reader_main']",         // reader_main wrapper
//     "[class*='app-page_content']",    // outermost app content
//   ];

//   let allChunks = [];
//   let foundSelector = null;

//   for (const sel of containerSelectors) {
//     const containers = Array.from(document.querySelectorAll(sel));
//     if (!containers.length) continue;

//     const chunks = [];
//     containers.forEach(c => chunks.push(...collectTextFromContainer(c)));

//     // Filter out very short chunks and deduplicate
//     const seen = new Set();
//     const clean = chunks.filter(c => {
//       if (c.length < 10 || seen.has(c)) return false;
//       seen.add(c);
//       return true;
//     });

//     console.log("[Study] Selector", sel, "->", containers.length, "containers,", clean.length, "chunks,", clean.join(" ").length, "chars");

//     // Accept if we got a reasonable amount of real text (> 1000 chars, < 500k chars)
//     const joined = clean.join(" ");
//     if (joined.length > 1000 && joined.length < 500000) {
//       allChunks = clean;
//       foundSelector = sel;
//       break;
//     }
//   }

//   if (!allChunks.length) {
//     // Last resort fallback — use innerText of entire body but warn
//     console.warn("[Study] WARNING: using full body text — Claude may hallucinate. Try reloading.");
//     return { paperText: (document.body.innerText || "").slice(0, 12000), paragraphs: [] };
//   }

//   const paperText = allChunks.join(" ");
//   console.log("[Study] Using selector:", foundSelector, "| paperText:", paperText.length, "chars");
//   return { paperText: paperText.slice(0, 15000), paragraphs: [] };
// }


// // ─── CLAIM HIGHLIGHTING ───────────────────────────────────────────────────────
// // Semantic Reader splits each word into its own <span> with its own text node.
// // Searching individual text nodes for multi-word probes always fails.
// //
// // CORRECT APPROACH:
// //   1. Search each paragraph's full .textContent (which joins all child text nodes)
// //   2. Once we find the paragraph + character offset, walk its text nodes
// //      accumulating lengths to find exactly which node(s) to split
// //   3. Insert the <mark> at that precise character position

// function highlightClaim(claimText, claimIdx) {
//   // Extract first 3 words as search probe — short enough to survive span-splitting
//   const words = claimText.trim().split(/\s+/);
//   const probes = [
//     words.slice(0, 5).join(" "),
//     words.slice(0, 4).join(" "),
//     words.slice(0, 3).join(" "),
//   ];

//   for (const probe of probes) {
//     if (probe.length < 6) continue;

//     // Walk every text node in the document
//     const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
//     let node;
//     while ((node = walker.nextNode())) {
//       // Skip script/style/our own marks
//       const tag = node.parentElement?.tagName?.toLowerCase();
//       if (tag === "script" || tag === "style" || tag === "mark") continue;

//       const txt = node.textContent;
//       const i = txt.indexOf(probe);
//       if (i === -1) continue;

//       // Found a text node containing the probe — insert mark here
//       console.log("[Study] Found probe \"" + probe.slice(0,20) + "\" in node:", txt.slice(Math.max(0,i-10), i+30));
//       if (insertMark(node, i, probe.length, claimText, claimIdx)) return true;
//     }
//   }

//   console.log("[Study] FAILED to highlight:", claimText.slice(0, 60));
//   return false;
// }

// function insertMark(textNode, startOffset, matchLength, claimText, claimIdx) {
//   try {
//     const parent = textNode.parentNode;
//     if (!parent || !document.body.contains(textNode)) return false;

//     // Split the text node at the start offset, then insert the mark before the second half.
//     // This is the most reliable approach — no surroundContents, no range spanning issues.
//     const preview = claimText.trim().split(/\s+/).slice(0, 6).join(" ");

//     // splitText(offset) splits textNode in place:
//     // textNode now holds text[0..offset], afterNode holds text[offset..]
//     const afterNode = textNode.splitText(startOffset);

//     const mark         = document.createElement("mark");
//     mark.className     = "rs-claim";
//     mark.dataset.claim = claimText;
//     mark.dataset.idx   = String(claimIdx);
//     mark.textContent   = preview + " …";
//     mark.title         = "Click to engage with this claim";
//     mark.addEventListener("click", () => openEIPanel(mark));

//     // Insert mark between the two halves of the original text node
//     parent.insertBefore(mark, afterNode);
//     return true;
//   } catch(e) {
//     console.log("[Study] insertMark error:", e.message);
//     return false;
//   }
// }


// // ─── ELABORATIVE INTERROGATION PANEL ─────────────────────────────────────────
// function openEIPanel(markEl) {
//   if (document.getElementById("rs-panel")) return; // one at a time

//   const claimText = markEl.dataset.claim;
//   const claimIdx  = parseInt(markEl.dataset.idx);
//   const context   = (markEl.closest("p, div") || markEl).textContent.slice(0, 500);

//   markEl.classList.add("rs-claim--active");

//   // ── Log: prompt opened
//   const promptRecord = {
//     claimIdx,
//     claimText,
//     panelOpenTime:     Date.now(),
//     firstKeypressTime: null,
//     revealClickTime:   null,
//     panelCloseTime:    null,
//     latencyToEngageMs: null,
//     writingDurationMs: null,
//     expertReadTimeMs:  null,
//     userResponse:      "",
//     responseChars:     0,
//     responseWords:     0,
//     skipped:           false,
//     revealed:          false,
//   };
//   SESSION.elaborativePrompts.push(promptRecord);
//   SESSION.summary.totalPromptsShown++;
//   const pIdx = SESSION.elaborativePrompts.length - 1;

//   // Build panel
//   const panel = document.createElement("div");
//   panel.id = "rs-panel";
//   panel.innerHTML = `
//     <div class="rs-panel-header">
//       <span class="rs-panel-icon">🔍</span>
//       <span class="rs-panel-title">Elaborative Interrogation</span>
//       <button class="rs-panel-close" title="Close">✕</button>
//     </div>
//     <div class="rs-panel-claim-label">THE CLAIM</div>
//     <div class="rs-panel-claim">${claimText}</div>
//     <div class="rs-panel-question">
//       Why is this true? How does it connect to what you already know?
//     </div>
//     <textarea class="rs-panel-textarea" id="rs-response"
//       placeholder="Write your explanation here before seeing the expert answer…"
//       rows="5"></textarea>
//     <div class="rs-panel-row">
//       <button class="rs-btn-reveal" id="rs-reveal" disabled>Reveal Expert Answer</button>
//       <span class="rs-char-count" id="rs-chars">0 characters</span>
//     </div>
//     <div id="rs-expert-section" style="display:none">
//       <div class="rs-expert-label">EXPERT EXPLANATION</div>
//       <div class="rs-expert-text" id="rs-expert-text">Loading…</div>
//     </div>
//     <button class="rs-btn-done" id="rs-done">Done — Continue Reading</button>
//   `;
//   document.body.appendChild(panel);

//   const textarea  = document.getElementById("rs-response");
//   const revealBtn = document.getElementById("rs-reveal");
//   const charSpan  = document.getElementById("rs-chars");
//   let firstKey    = false;
//   let revealed    = false;

//   textarea.addEventListener("keydown", () => {
//     if (!firstKey) {
//       firstKey = true;
//       promptRecord.firstKeypressTime = Date.now();
//       promptRecord.latencyToEngageMs = promptRecord.firstKeypressTime - promptRecord.panelOpenTime;
//     }
//   });

//   textarea.addEventListener("input", () => {
//     const len = textarea.value.trim().length;
//     charSpan.textContent   = `${len} characters`;
//     revealBtn.disabled     = len < 20;
//   });

//   revealBtn.addEventListener("click", () => {
//     revealed = true;
//     promptRecord.revealClickTime = Date.now();
//     promptRecord.revealed        = true;
//     promptRecord.userResponse    = textarea.value;
//     promptRecord.responseChars   = textarea.value.length;
//     promptRecord.responseWords   = textarea.value.trim().split(/\s+/).filter(Boolean).length;
//     if (promptRecord.firstKeypressTime)
//       promptRecord.writingDurationMs = promptRecord.revealClickTime - promptRecord.firstKeypressTime;
//     SESSION.summary.totalRevealed++;

//     revealBtn.disabled     = true;
//     revealBtn.textContent  = "Loading…";
//     document.getElementById("rs-expert-section").style.display = "block";

//     chrome.runtime.sendMessage({ type: "getExpertAnswer", claim: claimText, context }, res => {
//       document.getElementById("rs-expert-text").textContent =
//         res?.ok ? res.answer : "Error: " + (res?.error || "unknown");
//       revealBtn.textContent = "Expert Answer Revealed ✓";
//     });
//   });

//   function close() {
//     promptRecord.panelCloseTime = Date.now();
//     if (revealed) {
//       promptRecord.expertReadTimeMs = promptRecord.panelCloseTime - promptRecord.revealClickTime;
//       SESSION.summary.totalPromptsEngaged++;
//     } else if (textarea.value.trim().length < 20) {
//       promptRecord.skipped = true;
//       SESSION.summary.totalPromptsSkipped++;
//     } else {
//       SESSION.summary.totalPromptsEngaged++;
//       promptRecord.userResponse  = textarea.value;
//       promptRecord.responseChars = textarea.value.length;
//       promptRecord.responseWords = textarea.value.trim().split(/\s+/).filter(Boolean).length;
//     }
//     panel.remove();
//     markEl.classList.remove("rs-claim--active");
//     markEl.classList.add("rs-claim--done");
//   }

//   panel.querySelector(".rs-panel-close").addEventListener("click", close);
//   document.getElementById("rs-done").addEventListener("click", close);
//   textarea.focus();
// }


// // ─── END SESSION BUTTON ───────────────────────────────────────────────────────
// function addEndSessionButton() {
//   const btn = document.createElement("button");
//   btn.className   = "rs-end-btn";
//   btn.textContent = "End Reading Session";
//   btn.addEventListener("click", async () => {
//     btn.disabled    = true;
//     btn.textContent = "Saving…";

//     SESSION.endTime             = Date.now();
//     SESSION.totalDurationSeconds = Math.round((SESSION.endTime - SESSION.startTime) / 1000);

//     clearInterval(scrollInterval);

//     // Save to chrome storage
//     await chrome.storage.local.set({ [SESSION.sessionId]: SESSION });

//     // Download JSON
//     const blob = new Blob([JSON.stringify(SESSION, null, 2)], { type: "application/json" });
//     const url  = URL.createObjectURL(blob);
//     const a    = document.createElement("a");
//     a.href     = url;
//     a.download = `${SESSION.sessionId}.json`;
//     a.click();
//     URL.revokeObjectURL(url);

//     btn.textContent = "Session saved ✓";
//   });
//   document.body.appendChild(btn);
// }


// // ─── TOAST NOTIFICATION ───────────────────────────────────────────────────────
// let toastTimeout = null;
// function showToast(msg, isError = false, autoDismiss = 0) {
//   hideToast();
//   const t = document.createElement("div");
//   t.id = "rs-toast";
//   t.textContent = msg;
//   if (isError) t.classList.add("rs-toast--error");
//   document.body.appendChild(t);
//   if (autoDismiss) toastTimeout = setTimeout(hideToast, autoDismiss);
// }
// function hideToast() {
//   clearTimeout(toastTimeout);
//   document.getElementById("rs-toast")?.remove();
// }


// // ─── HELPERS ──────────────────────────────────────────────────────────────────
// function el(tag, cls) {
//   const e = document.createElement(tag);
//   if (cls) e.className = cls;
//   return e;
// }

// function extractPaperId() {
//   const m = window.location.pathname.match(/reader\/([^/?#]+)/i);
//   return m ? m[1] : "unknown";
// }
