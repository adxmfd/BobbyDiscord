const fs = require('fs');
const path = require('path');
const dataDir = path.join(__dirname, '..', 'data');
const appStateFile = path.join(dataDir, 'appstate.json');
const spreadsheetId = process.env.GOOGLE_SHEET_ID;

if (!fs.existsSync(appStateFile)) {
  console.error('appstate.json not found:', appStateFile);
  process.exit(1);
}

const s = JSON.parse(fs.readFileSync(appStateFile, 'utf8'));
// clear processed rows so poller will re-check rows 2..999
s[`${spreadsheetId}_processed`] = [];
s[spreadsheetId] = 1;
// reset count
s[`${spreadsheetId}_count`] = 0;
fs.writeFileSync(appStateFile, JSON.stringify(s, null, 2), 'utf8');
console.log('appstate updated:', appStateFile);
console.log(JSON.stringify(s, null, 2));
