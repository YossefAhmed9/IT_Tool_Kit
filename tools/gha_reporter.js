const path = require('path');

module.exports = async function* ghaReporter(source) {
  for await (const event of source) {
    if (event.type === 'test:fail') {
      const data = event.data || {};
      const err = data.details && data.details.error;
      const rawMsg = (err && ((err.cause && err.cause.message) || err.message)) || 'Test failed';
      const msg = String(rawMsg).replace(/\r?\n/g, ' | ').slice(0, 800);
      const file = data.file ? path.relative(process.cwd(), data.file).replace(/\\/g, '/') : '';
      const line = data.line || 1;
      const title = String(data.name || 'Test failure').replace(/[\r\n:,%]/g, ' ').slice(0, 120);
      yield `::error file=${file},line=${line},title=${title}::${msg}\n`;
    }
  }
};
