const fs = require('node:fs');
const { createOcrEngine, tidyOcr } = require('./ocr');

async function run() {
  if (!process.argv[2]) throw new Error('usage: node ocr-test.js <image>');
  const engine = createOcrEngine();
  try {
    console.log(tidyOcr(await engine.recognize(fs.readFileSync(process.argv[2]))));
  } finally { await engine.close(); }
}
run().catch(error => { console.error(error.message); process.exitCode = 1; });
