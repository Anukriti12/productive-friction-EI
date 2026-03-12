// content.js
// This script is injected directly into the Semantic Reader webpage.
// It can read and modify everything on the page.
// Flow:
//   1. Wait for the paper to fully render
//   2. Extract all paragraph text
//   3. Ask background.js to identify important claims via Claude
//   4. Find those claim sentences in the DOM and highlight them
//   5. When user clicks a highlighted claim, show the elaborative interrogation UI
//   6. User writes explanation, then can reveal expert answer

// ─── STEP 1: Wait for Semantic Reader to finish rendering ─────────────────────
// Semantic Reader is a React app — it doesn't load all content instantly.
// We use a MutationObserver to watch for when the paper content appears.

let initialized = false;

const observer = new MutationObserver(() => {
  // Look for the main paper content area
  // Semantic Reader renders paper sections inside elements with these classes
  const paperContent = document.querySelector('.reader-one-column-layout, .reader__container, [class*="reader"]');

  if (paperContent && !initialized) {
    // Give it an extra second to fully render all paragraphs
    setTimeout(() => {
      initialized = true;
      observer.disconnect(); // Stop watching — we're done waiting
      initializeExtension();
    }, 1500);
  }
});

observer.observe(document.body, { childList: true, subtree: true });

// Also try after 3 seconds as a fallback
setTimeout(() => {
  if (!initialized) {
    initialized = true;
    observer.disconnect();
    initializeExtension();
  }
}, 3000);


// ─── STEP 2: Main initialization ──────────────────────────────────────────────
async function initializeExtension() {
  console.log('[Elaborative] Extension initializing...');

  // Extract all readable text from the page
  const { paperText, paragraphs } = extractPaperText();

  if (!paperText || paperText.length < 500) {
    console.log('[Elaborative] Not enough text found, waiting...');
    return;
  }

  console.log(`[Elaborative] Extracted ${paperText.length} characters of text`);

  // Show a subtle loading indicator
  showLoadingBadge('Analyzing paper for key claims...');

  // Get claim count from settings (default 4)
  const { claimCount = 4 } = await chrome.storage.local.get('claimCount');

  // Ask background.js to call Claude and identify important claims
  chrome.runtime.sendMessage(
    { type: 'identifyClaims', paperText, claimCount },
    (response) => {
      hideLoadingBadge();

      if (!response || !response.success) {
        showLoadingBadge('Error: ' + (response?.error || 'Unknown error'), true);
        setTimeout(hideLoadingBadge, 4000);
        return;
      }

      const claims = response.claims;
      console.log('[Elaborative] Claims identified:', claims);

      // Highlight each claim in the DOM
      let highlighted = 0;
      claims.forEach(claim => {
        if (highlightClaimInDOM(claim, paragraphs)) {
          highlighted++;
        }
      });

      showLoadingBadge(`${highlighted} claims highlighted. Click to engage.`);
      setTimeout(hideLoadingBadge, 3000);
    }
  );
}


// ─── STEP 3: Extract paper text ───────────────────────────────────────────────
// Returns both the full text string and an array of paragraph DOM elements
function extractPaperText() {
  // Semantic Reader puts paper content in paragraph elements
  // Try several selectors to be robust across Semantic Reader versions
  const selectors = [
    'p',
    '[class*="paragraph"]',
    '[class*="text"]',
    '.reader-one-column-layout p',
  ];

  let paragraphs = [];
  for (const selector of selectors) {
    const found = Array.from(document.querySelectorAll(selector))
      .filter(el => el.textContent.trim().length > 50); // filter out tiny elements
    if (found.length > 5) {
      paragraphs = found;
      break;
    }
  }

  // Fallback: grab all text-containing divs
  if (paragraphs.length === 0) {
    paragraphs = Array.from(document.querySelectorAll('div'))
      .filter(el => el.children.length === 0 && el.textContent.trim().length > 80);
  }

  const paperText = paragraphs.map(p => p.textContent.trim()).join('\n\n');
  return { paperText, paragraphs };
}


// ─── STEP 4: Find and highlight a claim in the DOM ────────────────────────────
// Claude returns exact quote strings. We need to find them in the actual DOM
// and wrap them in a <mark> element so we can style and interact with them.
function highlightClaimInDOM(claimText, paragraphs) {
  // Try to find the paragraph containing this claim
  // We use a fuzzy match because whitespace and punctuation may differ slightly
  const normalized = claimText.replace(/\s+/g, ' ').trim().slice(0, 60);

  for (const para of paragraphs) {
    const paraText = para.textContent.replace(/\s+/g, ' ').trim();

    if (paraText.includes(normalized.slice(0, 40))) {
      // Found the right paragraph — now find the exact text span within it
      if (wrapTextInParagraph(para, claimText)) {
        return true;
      }
    }
  }

  // If exact match failed, try a looser match on just the first 30 chars
  const shortMatch = normalized.slice(0, 30);
  for (const para of paragraphs) {
    if (para.textContent.includes(shortMatch)) {
      if (wrapTextInParagraph(para, claimText)) {
        return true;
      }
    }
  }

  console.log('[Elaborative] Could not find claim in DOM:', claimText.slice(0, 50));
  return false;
}

function wrapTextInParagraph(para, claimText) {
  // Use TreeWalker to iterate only actual text nodes
  // This avoids matching against URLs or HTML attributes
  const walker = document.createTreeWalker(
    para,
    NodeFilter.SHOW_TEXT,  // text nodes only, no HTML tags or attributes
    null
  );

  const searchStr = claimText.replace(/\s+/g, ' ').trim().slice(0, 60);

  let node;
  while ((node = walker.nextNode())) {
    const text = node.textContent;
    const idx = text.indexOf(searchStr.slice(0, 30));

    if (idx !== -1) {
      // Split the text node into three parts:
      // [before the match] [the match] [after the match]
      const before = text.slice(0, idx);
      const matched = text.slice(idx, idx + searchStr.length);
      const after = text.slice(idx + searchStr.length);

      // Create the <mark> element
      const mark = document.createElement('mark');
      mark.className = 'elaborative-claim';
      mark.dataset.claim = claimText;  // store as dataset, no encoding needed
      mark.textContent = matched;

      // Replace the single text node with three new nodes
      const parent = node.parentNode;
      parent.insertBefore(document.createTextNode(before), node);
      parent.insertBefore(mark, node);
      parent.insertBefore(document.createTextNode(after), node);
      parent.removeChild(node);

      // Attach click handler
      mark.addEventListener('click', () => handleClaimClick(mark));
      return true;
    }
  }
  return false;
}
// Wrap the matching text inside a paragraph with a <mark> element
// function wrapTextInParagraph(para, claimText) {
//   const innerHTML = para.innerHTML;

//   // Clean up the claim text for use in a regex
//   // (escape special regex characters)
//   const escaped = claimText
//     .replace(/\s+/g, ' ')
//     .trim()
//     .slice(0, 80) // use first 80 chars for matching
//     .replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); // escape regex special chars

//   // Build a loose regex that allows HTML tags between words
//   // (Semantic Reader sometimes wraps individual words in spans)
//   const loosePattern = escaped
//     .split(' ')
//     .slice(0, 8) // use first 8 words
//     .join('(?:[^<]*(?:<[^>]+>[^<]*)*)?\\s*');

//   try {
//     const regex = new RegExp(`(${loosePattern})`, 'i');
//     const newHTML = innerHTML.replace(regex, (match) => {
//       return `<mark class="elaborative-claim" data-claim="${encodeURIComponent(claimText)}">${match}</mark>`;
//     });

//     if (newHTML !== innerHTML) {
//       para.innerHTML = newHTML;

//       // Attach click handler to the new mark element
//       const mark = para.querySelector('.elaborative-claim');
//       if (mark) {
//         mark.addEventListener('click', () => handleClaimClick(mark));
//       }
//       return true;
//     }
//   } catch (e) {
//     console.log('[Elaborative] Regex error:', e);
//   }
//   return false;
// }


// ─── STEP 5: Handle claim click — show the elaborative interrogation panel ────
function handleClaimClick(markElement) {
  // Don't open multiple panels
  if (document.getElementById('ei-panel')) return;

  // const claimText = decodeURIComponent(markElement.getAttribute('data-claim'));
  // const claimText = decodeURIComponent(markElement.dataset.claim);
  const claimText = markElement.dataset.claim;
  const context = markElement.closest('p, div')?.textContent || '';

  // Mark this claim as active
  markElement.classList.add('elaborative-claim--active');

  // Build the panel
  const panel = document.createElement('div');
  panel.id = 'ei-panel';
  panel.innerHTML = `
    <div id="ei-header">
      <span id="ei-icon">🔍</span>
      <span id="ei-title">Elaborative Interrogation</span>
      <button id="ei-close">✕</button>
    </div>

    <div id="ei-claim-box">
      <div id="ei-claim-label">The claim:</div>
      <div id="ei-claim-text">${claimText}</div>
    </div>

    <div id="ei-prompt">
      Why is this true? How does it connect to what you already know?
    </div>

    <textarea
      id="ei-response"
      placeholder="Write your explanation here before seeing the expert answer..."
      rows="5"
    ></textarea>

    <div id="ei-buttons">
      <button id="ei-reveal-btn" disabled>
        Reveal Expert Answer
      </button>
      <span id="ei-char-count">0 characters</span>
    </div>

    <div id="ei-expert-section" style="display:none;">
      <div id="ei-divider"></div>
      <div id="ei-expert-label">Expert explanation:</div>
      <div id="ei-expert-text">Loading...</div>
    </div>

    <div id="ei-footer">
      <button id="ei-done-btn">Done — Continue Reading</button>
    </div>
  `;

  document.body.appendChild(panel);

  // Enable reveal button only after user has typed something meaningful
  const textarea = document.getElementById('ei-response');
  const revealBtn = document.getElementById('ei-reveal-btn');
  const charCount = document.getElementById('ei-char-count');

  textarea.addEventListener('input', () => {
    const len = textarea.value.trim().length;
    charCount.textContent = `${len} characters`;
    revealBtn.disabled = len < 20; // require at least 20 chars
  });

  // Reveal button: fetch expert answer from Claude
  revealBtn.addEventListener('click', () => {
    revealBtn.disabled = true;
    revealBtn.textContent = 'Loading...';
    document.getElementById('ei-expert-section').style.display = 'block';

    chrome.runtime.sendMessage(
      { type: 'getExpertAnswer', claim: claimText, context: context.slice(0, 500) },
      (response) => {
        if (response?.success) {
          document.getElementById('ei-expert-text').textContent = response.answer;
        } else {
          document.getElementById('ei-expert-text').textContent =
            'Error getting answer: ' + (response?.error || 'unknown');
        }
        revealBtn.textContent = 'Expert Answer Revealed';
      }
    );
  });

  // Close button
  document.getElementById('ei-close').addEventListener('click', closePanel);
  document.getElementById('ei-done-btn').addEventListener('click', closePanel);

  function closePanel() {
    panel.remove();
    markElement.classList.remove('elaborative-claim--active');
    markElement.classList.add('elaborative-claim--done');
  }

  // Focus the textarea
  textarea.focus();
}


// ─── UTILITY: Loading badge ────────────────────────────────────────────────────
function showLoadingBadge(message, isError = false) {
  hideLoadingBadge();
  const badge = document.createElement('div');
  badge.id = 'ei-badge';
  badge.textContent = message;
  if (isError) badge.classList.add('ei-badge--error');
  document.body.appendChild(badge);
}

function hideLoadingBadge() {
  const existing = document.getElementById('ei-badge');
  if (existing) existing.remove();
}
