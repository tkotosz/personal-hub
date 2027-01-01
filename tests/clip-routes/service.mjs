// Stands in for trips behind the proxy of check.mjs: `/clip` without a range is an answer that never ends, all else
// is a small one. `/open` says how many of the endless ones are under way.
import { createServer } from 'node:http';

let open = 0;
const piece = Buffer.alloc(512 * 1024);
createServer((request, response) => {
  if (request.url === '/open') return response.end(String(open));
  if (!request.url.endsWith('/clip') || request.headers.range) return response.end('small');
  open++;
  const send = () => { while (!response.destroyed && response.write(piece)); };
  response.on('drain', send).on('close', () => open--);
  send();
}).listen(8081);
