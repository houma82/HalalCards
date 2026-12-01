// The Cloudflare entry: the only server file that uses Cloudflare globals or imports wasm. Everything else is
// in cloudflare.js, which the Node tests run with fakes.
import cloudflare from './cloudflare.js';
import games from './games/index.js';
import tarneebWasm from '../web/tarneeb.wasm';
import fourHundredWasm from '../web/400.wasm';
import leekhaWasm from '../web/leekha.wasm';
import trexWasm from '../web/trex.wasm';

const { fetch, RoomObject, LimitObject } = cloudflare.makeServer({
  games,
  wasm: { 'tarneeb.wasm': tarneebWasm, '400.wasm': fourHundredWasm, 'leekha.wasm': leekhaWasm, 'trex.wasm': trexWasm },
  platform: { WebSocketPair, upgrade: client => new Response(null, { status: 101, webSocket: client }) },
});

export default { fetch };
export { RoomObject, LimitObject };
