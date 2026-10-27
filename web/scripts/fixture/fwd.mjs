// In each peer container: TCP forwarders on the control network only.
//   0.0.0.0:9223 -> 127.0.0.1:9222   Chromium's CDP (it binds loopback) for the controller
//   127.0.0.1:5287 -> <ctl>:5287     the dev server, so pages stay on http://127.0.0.1:5287 (a secure context: the
//                                     service worker works) as in cowatch-bench.ts
//   node fwd.mjs <ctl ip>
import net from 'node:net';
const ctl = process.argv[2];
const pipe = (listenHost, listenPort, host, port) => net.createServer((c) => {
	const u = net.connect(port, host);
	c.on('error', () => u.destroy()); u.on('error', () => c.destroy());
	c.pipe(u).pipe(c);
}).listen(listenPort, listenHost);
pipe('0.0.0.0', 9223, '127.0.0.1', 9222);
pipe('127.0.0.1', 5287, ctl, 5287);
