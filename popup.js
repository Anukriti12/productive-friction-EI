// popup.js
// This runs inside the small popup window when you click the extension icon.
// Its only job: save your API key and settings to Chrome's local storage.

// When the popup opens, load whatever was previously saved
document.addEventListener('DOMContentLoaded', () => {
  chrome.storage.local.get(['apiKey', 'claimCount'], (result) => {
    if (result.apiKey) {
      document.getElementById('apiKey').value = result.apiKey;
    }
    if (result.claimCount) {
      document.getElementById('claimCount').value = result.claimCount;
    }
  });
});

// When user clicks Save, store the values
document.getElementById('save').addEventListener('click', () => {
  const apiKey = document.getElementById('apiKey').value.trim();
  const claimCount = parseInt(document.getElementById('claimCount').value);

  if (!apiKey.startsWith('sk-ant-')) {
    document.getElementById('status').textContent = 'API key should start with sk-ant-';
    document.getElementById('status').style.color = '#f87171';
    return;
  }

  chrome.storage.local.set({ apiKey, claimCount }, () => {
    document.getElementById('status').textContent = 'Saved!';
    setTimeout(() => {
      document.getElementById('status').textContent = '';
    }, 2000);
  });
});