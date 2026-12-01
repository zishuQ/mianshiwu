// Isolate Tesseract's nested worker so a failed initialization can be terminated.
const { parentPort, workerData } = require('node:worker_threads');
const { createWorker } = require('tesseract.js');

function reportError(error) {
  parentPort.postMessage({ error: String(error?.message || error) });
}

async function start() {
  const worker = await createWorker(['chi_sim', 'eng'], 1, {
    langPath: workerData.langPath,
    cacheMethod: 'none',
    gzip: true,
    errorHandler: reportError
  });
  parentPort.on('message', async (image) => {
    try {
      const { data } = await worker.recognize(Buffer.from(image));
      parentPort.postMessage({ text: data.text || '' });
    } catch (error) {
      reportError(error);
    }
  });
  parentPort.postMessage({ ready: true });
}
start().catch(reportError);
