// Author: l-kimani (https://github.com/l-kimani)
// SPDX-License-Identifier: MIT

// Fill seats with bots so you can try a game alone: node test/bots.mjs GAMECODE 2
import { findPlay } from './bot.mjs';

const [code, count = '1', pause = '1500'] = process.argv.slice(2);
const BASE = process.env.BASE ?? 'http://localhost:8787';
const tag = Date.now().toString(36).slice(-4);

for (let k = 0; k < Number(count); k++) {
  const name = `${['Maya', 'Otis', 'Priya'][k]}_${tag}`;
  const res = await fetch(`${BASE}/api/signup`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE }, body: JSON.stringify({ name, password: `bot-${crypto.randomUUID()}` }),
  });
  if (!res.ok) throw new Error((await res.json()).error);
  const headers = { Cookie: res.headers.get('set-cookie').split(';')[0], Origin: BASE };
  new WebSocket(`${BASE.replace('http', 'ws')}/ws/hub`, { headers });
  let acted = 0;
  sit();
  console.log(name, 'joined', code);

  function sit() {
    const ws = new WebSocket(`${BASE.replace('http', 'ws')}/ws/game/${code}`, { headers });
    ws.onmessage = ({ data }) => {
      const { game } = JSON.parse(data);
      if (game?.status === 'finished') setTimeout(() => process.exit(0), 60_000);
      if (game?.status !== 'playing' || game.current !== game.you || game.turn === acted) return;
      acted = game.turn;
      setTimeout(() => {
        const move = findPlay(game.board, game.rack);
        ws.send(JSON.stringify(move ? { type: 'play', turn: game.turn, tiles: move.tiles } : { type: 'pass', turn: game.turn }));
      }, Number(pause));
    };
    ws.onclose = (e) => {
      console.log(name, 'closed', e.code, e.reason);
      if (e.code < 4000) setTimeout(sit, 1000);
    };
  }
}
