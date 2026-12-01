const fs = require('node:fs');
const path = require('node:path');

// These are the same language packs used by the development and packaged apps.
const destination = path.join(__dirname, 'tessdata');
fs.mkdirSync(destination, { recursive: true });
for (const language of ['chi_sim', 'eng']) {
  const name = language + '.traineddata.gz';
  const source = require.resolve('@tesseract.js-data/' + language + '/4.0.0/' + name);
  fs.copyFileSync(source, path.join(destination, name));
}
