import assert from 'node:assert/strict';
import test from 'node:test';
import { KobayakawaMatch } from '../src/games/kobayakawa/game.js';
import type { KbAction, KbView } from '../src/games/kobayakawa/types.js';
import type { GameToPlatform, PlatformToGame, Seat } from '../src/protocol/protocol.js';

const MATCH_ID = 'match-1';

function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function setup(count: number, seed: number) {
  const messages: GameToPlatform[] = [];
  const game = new KobayakawaMatch((message) => messages.push(message), lcg(seed));
  const seats: Seat[] = Array.from({ length: count }, (_, index) => ({
    userId: `u${index + 1}`,
    name: `玩家${index + 1}`,
    seat: index,
  }));
  const create: PlatformToGame = {
    v: 1,
    t: 'match.create',
    matchId: MATCH_ID,
    gameId: 'kobayakawa',
    seats,
    settings: {},
  };
  game.handle(create);
  return { game, messages, seats };
}

function readyAll(game: KobayakawaMatch, seats: Seat[]): void {
  for (const seat of seats) {
    game.handle({ v: 1, t: 'player.ready', matchId: MATCH_ID, playerId: seat.userId });
  }
}

let actionCounter = 0;

function act(game: KobayakawaMatch, userId: string, action: KbAction): void {
  actionCounter += 1;
  game.handle({
    v: 1,
    t: 'action',
    matchId: MATCH_ID,
    playerId: userId,
    seq: actionCounter,
    actionId: `a${actionCounter}`,
    action,
  });
}

function lastView(messages: GameToPlatform[], userId: string | null): KbView {
  const target = userId === null ? 'spectator' : `player:${userId}`;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.t === 'view' && message.to === target) return message.view as KbView;
  }
  throw new Error(`no view for ${target}`);
}

function lastActions(messages: GameToPlatform[], userId: string): unknown[] {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.t === 'view' && message.to === `player:${userId}`) {
      return message.actions ?? [];
    }
  }
  return [];
}

function lastError(messages: GameToPlatform[]) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.t === 'error') return message;
  }
  return undefined;
}

function currentView(messages: GameToPlatform[]): KbView {
  const spectator = lastView(messages, null);
  if (!spectator.turn) throw new Error('no current turn');
  return lastView(messages, spectator.turn);
}

function ownHand(view: KbView, userId: string): number | undefined {
  return view.players.find((player) => player.userId === userId)?.hand;
}

function driveDraw(
  game: KobayakawaMatch,
  messages: GameToPlatform[],
  mode: 'replace' | 'keep-hand' = 'replace',
): void {
  let guard = 0;
  while (lastView(messages, null).phase === 'draw') {
    guard += 1;
    if (guard > 100) throw new Error('draw phase stuck');
    const spectator = lastView(messages, null);
    const actor = spectator.turn;
    if (!actor) throw new Error('draw turn missing');
    if (mode === 'replace') {
      act(game, actor, { type: 'replace' });
      continue;
    }
    act(game, actor, { type: 'draw' });
    const view = lastView(messages, actor);
    assert.equal(typeof view.drawn, 'number');
    act(game, actor, { type: 'keep', keep: 'hand' });
  }
}

function driveBettingFold(
  game: KobayakawaMatch,
  messages: GameToPlatform[],
): void {
  let guard = 0;
  while (lastView(messages, null).phase === 'betting') {
    guard += 1;
    if (guard > 100) throw new Error('betting phase stuck');
    const view = currentView(messages);
    const actor = view.you!.userId;
    if (view.options.bet.canFold) {
      act(game, actor, { type: 'fold' });
    } else {
      const amount = view.options.bet.amounts[0];
      assert.equal(typeof amount, 'number');
      act(game, actor, { type: 'bet', amount: amount! });
    }
  }
}

function orderFromStart(view: KbView): string[] {
  const index = view.players.findIndex((player) => player.userId === view.startPlayerId);
  const ids = view.players.map((player) => player.userId);
  return [...ids.slice(index), ...ids.slice(0, index)];
}

test('3 人开局：12 张牌、每人 11 枚、自己手牌可见而对手不可见', () => {
  const { game, messages, seats } = setup(3, 1);
  const waiting = lastView(messages, seats[0]!.userId);
  assert.equal(waiting.status, 'waiting');
  assert.equal(waiting.round, 0);
  assert.equal(waiting.players[0]!.chips, 10);
  assert.equal(waiting.players[0]!.hand, undefined);

  readyAll(game, seats);
  const view = lastView(messages, seats[0]!.userId);
  assert.equal(view.status, 'playing');
  assert.equal(view.phase, 'draw');
  assert.equal(view.round, 1);
  assert.equal(view.deckCount, 8);
  for (const player of view.players) assert.equal(player.chips, 11);
  assert.equal(typeof ownHand(view, seats[0]!.userId), 'number');
  assert.equal(view.players[1]!.hand, undefined);
  assert.ok(view.startPlayerId);
  assert.ok(view.turn);

  const spectator = lastView(messages, null);
  assert.equal(spectator.youAreSpectator, true);
  assert.equal(spectator.drawn, null);
  const visible = [
    ...spectator.players.map((player) => player.hand),
    spectator.kobayakawa,
  ];
  for (const value of visible) assert.equal(typeof value, 'number');
  assert.equal(new Set(visible).size, 4);
  for (const value of visible) {
    assert.ok(value! >= 1 && value! <= 12);
  }
});

test('8 人开局使用 27 张牌，牌堆剩 18 张', () => {
  const { game, messages, seats } = setup(8, 2);
  readyAll(game, seats);
  const view = lastView(messages, null);
  assert.equal(view.deckCount, 18);
  assert.equal(view.players.length, 8);
  assert.equal(new Set(view.players.map((player) => player.hand)).size, 8);
  for (const player of view.players) assert.equal(player.chips, 11);
});

test('抽牌后自己能看到新牌，保留新牌时旧手牌公开弃掉', () => {
  const { game, messages, seats } = setup(3, 3);
  readyAll(game, seats);
  const spectator = lastView(messages, null);
  const actor = spectator.turn!;
  const before = lastView(messages, actor);
  const oldHand = ownHand(before, actor)!;
  assert.equal(typeof oldHand, 'number');

  act(game, actor, { type: 'draw' });
  const drawnView = lastView(messages, actor);
  assert.equal(typeof drawnView.drawn, 'number');
  assert.equal(drawnView.options.keep, true);
  assert.deepEqual(drawnView.options.bet.amounts, []);
  const drawn = drawnView.drawn!;
  const opponent = seats.find((seat) => seat.userId !== actor)!.userId;
  assert.equal(lastView(messages, opponent).drawn, null);

  act(game, actor, { type: 'keep', keep: 'draw' });
  const after = lastView(messages, actor);
  assert.equal(ownHand(after, actor), drawn);
  assert.equal(after.drawn, null);
  assert.equal(after.discards.at(-1)?.value, oldHand);
  assert.equal(after.discards.at(-1)?.byUserId, actor);
  assert.equal(
    lastView(messages, opponent).players.find((player) => player.userId === actor)?.hand,
    undefined,
  );
  assert.notEqual(after.turn, actor);
});

test('保留原手牌时新抽到的牌公开弃掉', () => {
  const { game, messages, seats } = setup(3, 4);
  readyAll(game, seats);
  const actor = lastView(messages, null).turn!;
  const hand = ownHand(lastView(messages, actor), actor)!;
  assert.equal(typeof hand, 'number');
  act(game, actor, { type: 'draw' });
  const drawn = lastView(messages, actor).drawn!;
  act(game, actor, { type: 'keep', keep: 'hand' });
  const view = lastView(messages, actor);
  assert.equal(ownHand(view, actor), hand);
  assert.equal(view.discards.at(-1)?.value, drawn);
});

test('更换小早川会公开旧值，并消耗一张牌', () => {
  const { game, messages, seats } = setup(3, 5);
  readyAll(game, seats);
  const actor = lastView(messages, null).turn!;
  const before = lastView(messages, actor);
  const old = before.kobayakawa!;
  const deckCount = before.deckCount;
  act(game, actor, { type: 'replace' });
  const after = lastView(messages, actor);
  assert.notEqual(after.kobayakawa, old);
  assert.equal(after.deckCount, deckCount - 1);
  assert.equal(after.discards.at(-1)?.value, old);
  assert.equal(after.discards.at(-1)?.byUserId, null);
  assert.ok(
    after.log.some((entry) =>
      entry.text.includes(`换成`) && entry.text.includes(String(after.kobayakawa)),
    ),
  );
});

test('下注、强制参战与退出者预测：预测在摊牌前保持隐藏', () => {
  const { game, messages, seats } = setup(4, 6);
  readyAll(game, seats);
  driveDraw(game, messages);

  let spectator = lastView(messages, null);
  assert.equal(spectator.phase, 'betting');
  const p1 = spectator.turn!;
  const order = orderFromStart(spectator);
  const [first, second, third, fourth] = order as [string, string, string, string];
  assert.equal(p1, first);

  act(game, first, { type: 'bet', amount: 1 });
  act(game, second, { type: 'bet', amount: 1 });
  act(game, third, { type: 'fold' });
  act(game, fourth, { type: 'fold' });

  spectator = lastView(messages, null);
  assert.equal(spectator.phase, 'prediction');
  assert.equal(spectator.turn, third);
  const thirdView = lastView(messages, third);
  assert.deepEqual(thirdView.options.predict.targets.sort(), [first, second].sort());
  assert.deepEqual(thirdView.options.predict.amounts, [1, 2, 3]);
  assert.equal(thirdView.predictions.length, 0);

  act(game, third, { type: 'predict', targetUserId: first, amount: 2 });
  spectator = lastView(messages, null);
  assert.equal(spectator.phase, 'prediction');
  assert.equal(spectator.turn, fourth);

  const firstView = lastView(messages, first);
  const thirdPublic = firstView.players.find((player) => player.userId === third)!;
  assert.equal(thirdPublic.hasPredicted, true);
  assert.equal(thirdPublic.prediction, undefined);
  assert.equal(firstView.predictions.length, 0);

  act(game, fourth, { type: 'predict', targetUserId: second, amount: 1 });
  spectator = lastView(messages, null);
  assert.equal(spectator.phase, 'draw');
  assert.equal(spectator.round, 2);
  assert.equal(spectator.lastRound?.round, 1);
  assert.equal(spectator.lastRound?.predictions.length, 2);
  const winner = spectator.lastRound!.winnerUserId!;
  const thirdPrediction = spectator.lastRound!.predictions.find(
    (entry) => entry.userId === third,
  )!;
  const fourthPrediction = spectator.lastRound!.predictions.find(
    (entry) => entry.userId === fourth,
  )!;
  assert.equal(thirdPrediction.correct, winner === first);
  assert.equal(fourthPrediction.correct, winner === second);
  assert.equal(spectator.lastRound!.pot, 2);
  assert.equal(spectator.predictions.length, 0);

  const chips = new Map(spectator.players.map((player) => [player.userId, player.chips]));
  for (const entry of spectator.lastRound!.players) {
    const expected = winner === entry.userId ? 11 - entry.bet + 2 : 11 - entry.bet;
    assert.equal(chips.get(entry.userId), expected + 1);
  }
  const thirdChips = 11 - 2 + (thirdPrediction.correct ? 4 : 0);
  const fourthChips = 11 - 1 + (fourthPrediction.correct ? 2 : 0);
  assert.equal(chips.get(third), thirdChips + 1);
  assert.equal(chips.get(fourth), fourthChips + 1);
});

test('无人参战时最后一名玩家必须参战，且单人参战不亮牌', () => {
  const { game, messages, seats } = setup(3, 7);
  readyAll(game, seats);
  driveDraw(game, messages);
  const order = orderFromStart(lastView(messages, null));
  const [first, second, last] = order as [string, string, string];

  act(game, first, { type: 'fold' });
  act(game, second, { type: 'fold' });
  const lastViewBefore = lastView(messages, last);
  assert.equal(lastViewBefore.options.bet.canFold, false);
  assert.deepEqual(lastViewBefore.options.bet.amounts, [1]);

  act(game, last, { type: 'fold' });
  const error = lastError(messages);
  assert.equal(error?.code, 'E_MUST_ENTER');

  act(game, last, { type: 'bet', amount: 1 });
  const spectator = lastView(messages, null);
  assert.equal(spectator.round, 2);
  assert.equal(spectator.lastRound?.winnerUserId, last);
  assert.equal(spectator.lastRound?.pot, 1);
  assert.equal(spectator.lastRound?.players.length, 0);
  assert.equal(spectator.players.find((player) => player.userId === last)?.hand !== undefined, true);
  for (const player of spectator.players) assert.equal(player.chips, 12);
});

test('退出者已投入的筹码留在底池中', () => {
  const { game, messages, seats } = setup(3, 8);
  readyAll(game, seats);
  driveDraw(game, messages);
  const order = orderFromStart(lastView(messages, null));
  const [first, second, third] = order as [string, string, string];

  act(game, first, { type: 'bet', amount: 1 });
  act(game, second, { type: 'bet', amount: 2 });
  act(game, third, { type: 'bet', amount: 2 });
  act(game, first, { type: 'fold' });

  const spectator = lastView(messages, null);
  assert.equal(spectator.phase, 'prediction');
  const predictionView = lastView(messages, first);
  assert.equal(predictionView.options.predict.targets.length, 2);
  act(game, first, { type: 'predict', targetUserId: second, amount: 1 });

  const final = lastView(messages, null);
  assert.equal(final.lastRound?.pot, 5);
  assert.equal(
    final.lastRound?.players.find((player) => player.userId === first),
    undefined,
  );
  assert.equal(final.lastRound?.players.length, 2);
});

test('同分时按本轮行动顺序判定胜者', () => {
  let scenario:
    | {
        game: KobayakawaMatch;
        messages: GameToPlatform[];
        order: string[];
        tied: string[];
      }
    | undefined;

  for (let seed = 1; seed <= 400 && !scenario; seed += 1) {
    const { game, messages, seats } = setup(3, seed);
    readyAll(game, seats);
    driveDraw(game, messages, 'keep-hand');
    const spectator = lastView(messages, null);
    if (spectator.phase !== 'betting') continue;
    const hands = new Map(
      spectator.players.map((player) => [player.userId, player.hand!]),
    );
    const kobayakawa = spectator.kobayakawa!;
    const lowest = Math.min(...[...hands.values()]);
    const order = orderFromStart(spectator);
    const scores = new Map(
      order.map((userId) => {
        const hand = hands.get(userId)!;
        return [userId, hand === lowest ? hand + kobayakawa : hand];
      }),
    );
    const top = Math.max(...[...scores.values()]);
    const tied = order.filter((userId) => scores.get(userId) === top);
    if (tied.length >= 2) scenario = { game, messages, order, tied };
  }

  assert.ok(scenario, 'expected to find a tied showdown within 400 seeds');
  const { game, messages, order, tied } = scenario;
  for (const userId of order) act(game, userId, { type: 'bet', amount: 1 });
  const final = lastView(messages, null);
  assert.ok(final.lastRound);
  assert.equal(final.lastRound!.winnerUserId, tied[0]);
  assert.equal(final.lastRound!.players.length, 3);
  const topScores = final.lastRound!.players.filter(
    (player) => player.score === Math.max(...final.lastRound!.players.map((entry) => entry.score)),
  );
  assert.ok(topScores.length >= 2);
});

test('5 轮后结束并公布最终筹码与胜者', () => {
  const { game, messages, seats } = setup(3, 9);
  readyAll(game, seats);
  let guard = 0;
  let spectator = lastView(messages, null);
  while (spectator.status === 'playing') {
    guard += 1;
    if (guard > 200) throw new Error('game did not finish');
    if (spectator.phase === 'draw') {
      const actor = spectator.turn;
      assert.ok(actor);
      act(game, actor!, { type: 'replace' });
    } else if (spectator.phase === 'betting') {
      driveBettingFold(game, messages);
    } else {
      throw new Error(`unexpected phase ${spectator.phase}`);
    }
    spectator = lastView(messages, null);
  }

  assert.equal(spectator.status, 'finished');
  assert.equal(spectator.phase, 'finished');
  assert.equal(spectator.round, 5);
  assert.equal(spectator.lastRound?.round, 5);
  assert.ok(spectator.result);
  assert.equal(spectator.result!.rounds, 5);
  const top = Math.max(...spectator.players.map((player) => player.chips));
  for (const player of spectator.players) {
    assert.equal(player.hand === undefined, false);
    assert.equal(player.chips, top);
  }
  assert.equal(spectator.result!.winners.length, 3);
  assert.ok(spectator.log.length > 0);
});

test('非当前玩家操作会被拒绝', () => {
  const { game, messages, seats } = setup(3, 10);
  readyAll(game, seats);
  const actor = lastView(messages, null).turn!;
  const other = seats.find((seat) => seat.userId !== actor)!.userId;
  act(game, other, { type: 'replace' });
  const error = lastError(messages);
  assert.equal(error?.code, 'E_TURN');
});

test('当前玩家的可选操作与选项一致', () => {
  const { game, messages, seats } = setup(3, 11);
  readyAll(game, seats);
  const actor = lastView(messages, null).turn!;
  const view = lastView(messages, actor);
  const actions = lastActions(messages, actor) as { type: string }[];
  assert.equal(view.options.draw, true);
  assert.deepEqual(
    actions.map((action) => action.type).sort(),
    ['draw', 'replace'],
  );
  act(game, actor, { type: 'draw' });
  const pending = lastView(messages, actor);
  assert.equal(pending.options.keep, true);
  const keepActions = lastActions(messages, actor) as { type: string; keep?: string }[];
  assert.deepEqual(
    keepActions.map((action) => action.keep).sort(),
    ['draw', 'hand'],
  );
});

test('平台集成：真实 worker 路由私密视图并执行换牌', async () => {
  const { createPlatform } = await import('../src/platform/server.js');
  const { openDb } = await import('../src/platform/db.js');
  const { createUser } = await import('../src/platform/auth.js');
  const { loadConfig } = await import('../src/platform/config.js');
  const { io: connectIo } = await import('socket.io-client');

  const db = openDb(':memory:');
  const host = createUser(db, 'KbHost', 'kbhost1', { email: 'kbhost@test.local' }).user;
  const guest1 = createUser(db, 'KbGuest1', 'kbguest1', { email: 'kbguest1@test.local' }).user;
  const guest2 = createUser(db, 'KbGuest2', 'kbguest2', { email: 'kbguest2@test.local' }).user;
  createUser(db, 'KbSpec', 'kbspec1', { email: 'kbspec@test.local' });

  const config = {
    ...loadConfig(),
    port: 0,
    host: '127.0.0.1',
    dbPath: ':memory:',
    webDir: new URL('../web', import.meta.url).pathname,
    publicOrigin: null,
    publicOrigins: [],
    cookieSecure: false,
    sessionTtlMs: 60_000,
    gameSecret: 'kobayakawa-test-secret',
    loginRateLimit: 100,
    emailDebug: true,
    smtpHost: null,
    adminEmail: null,
    roomWaitTimeoutMs: 60_000,
  };
  const platform = createPlatform(config, db);
  const base = `http://127.0.0.1:${await platform.listen(0, '127.0.0.1')}`;
  const sockets: any[] = [];
  try {
    const login = async (email: string, password: string) => {
      const response = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(response.status, 200);
      return response.headers.getSetCookie()[0]!.split(';')[0]!;
    };
    const api = async (path: string, cookie: string, init: RequestInit = {}) => {
      const response = await fetch(`${base}${path}`, {
        ...init,
        headers: {
          ...(init.body ? { 'content-type': 'application/json' } : {}),
          Cookie: cookie,
          ...(init.headers ?? {}),
        },
      });
      const body = await response.json().catch(() => ({}));
      assert.ok(response.ok, `${path}: ${response.status} ${JSON.stringify(body)}`);
      return body;
    };
    const cookies = [
      await login('kbhost@test.local', 'kbhost1'),
      await login('kbguest1@test.local', 'kbguest1'),
      await login('kbguest2@test.local', 'kbguest2'),
      await login('kbspec@test.local', 'kbspec1'),
    ];
    const [hostCookie, guest1Cookie, guest2Cookie, specCookie] = cookies as [
      string,
      string,
      string,
      string,
    ];
    const created = await api('/api/rooms', hostCookie, {
      method: 'POST',
      body: JSON.stringify({ gameId: 'kobayakawa' }),
    });
    const roomId = created.room.id as string;
    await api(`/api/rooms/${roomId}/join`, guest1Cookie, { method: 'POST', body: '{}' });
    await api(`/api/rooms/${roomId}/join`, guest2Cookie, { method: 'POST', body: '{}' });
    for (const cookie of [hostCookie, guest1Cookie, guest2Cookie]) {
      await api(`/api/rooms/${roomId}/ready`, cookie, {
        method: 'POST',
        body: JSON.stringify({ ready: true }),
      });
    }

    const connect = (cookie: string) =>
      new Promise<any>((resolve, reject) => {
        const socket = connectIo(base, {
          transports: ['websocket'],
          extraHeaders: { Cookie: cookie },
          reconnection: false,
          timeout: 3000,
        });
        socket.once('connect', () => resolve(socket));
        socket.once('connect_error', reject);
      });
    const hostSocket = await connect(hostCookie);
    const guest1Socket = await connect(guest1Cookie);
    const guest2Socket = await connect(guest2Cookie);
    const specSocket = await connect(specCookie);
    sockets.push(hostSocket, guest1Socket, guest2Socket, specSocket);
    const views: any[] = [];
    for (const [index, socket] of [
      hostSocket,
      guest1Socket,
      guest2Socket,
      specSocket,
    ].entries()) {
      socket.on('game.view', (payload: any) => {
        if (payload.view?.schema === 'kobayakawa-v1') views[index] = payload;
      });
    }
    await hostSocket.emit('room.subscribe', { roomId });
    await guest1Socket.emit('room.subscribe', { roomId });
    await guest2Socket.emit('room.subscribe', { roomId });
    await specSocket.emit('room.subscribe', { roomId, spectate: true });
    await api(`/api/rooms/${roomId}/start`, hostCookie, { method: 'POST', body: '{}' });

    const waitFor = async (check: () => boolean, label: string) => {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        if (check()) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`${label} timeout`);
    };
    await waitFor(
      () => views.filter(Boolean).length === 4 && Boolean(views[0]!.matchId),
      'initial match views',
    );
    for (const socket of [hostSocket, guest1Socket, guest2Socket]) {
      socket.emit('game.ready', { matchId: views[0]!.matchId });
    }
    await waitFor(
      () => views.filter(Boolean).length === 4 && views.every((payload) => payload.view.status === 'playing'),
      'playing views',
    );

    const hostView = views[0]!.view;
    assert.equal(hostView.you.userId, host.id);
    assert.equal(typeof hostView.players.find((player: any) => player.userId === host.id)?.hand, 'number');
    for (const opponent of hostView.players.filter((player: any) => player.userId !== host.id)) {
      assert.equal(opponent.hand, undefined);
    }
    const specView = views[3]!.view;
    assert.equal(specView.you, null);
    assert.equal(specView.youAreSpectator, true);
    for (const player of specView.players) assert.equal(typeof player.hand, 'number');
    assert.equal(specView.deckCount, 8);
    assert.equal(specView.round, 1);
    assert.equal(specView.players.length, 3);

    const activeId = specView.turn as string;
    const activeIndex = [host.id, guest1.id, guest2.id].indexOf(activeId);
    assert.ok(activeIndex >= 0);
    const activeSocket = [hostSocket, guest1Socket, guest2Socket][activeIndex]!;
    const activeView = views[activeIndex]!.view;
    const oldKobayakawa = activeView.kobayakawa as number;
    const ack = await new Promise<any>((resolve) => {
      activeSocket.emit(
        'game.action',
        {
          matchId: views[activeIndex]!.matchId,
          seq: views[activeIndex]!.seq,
          actionId: 'koba-integration-1',
          action: { type: 'replace' },
        },
        resolve,
      );
    });
    assert.deepEqual(ack, { ok: true });
    await waitFor(
      () => views[3]!.view.kobayakawa !== oldKobayakawa,
      'kobayakawa replacement view',
    );
    const after = views[3]!.view;
    assert.equal(after.deckCount, 7);
    assert.equal(after.discards.at(-1)?.value, oldKobayakawa);
    assert.equal(after.discards.at(-1)?.byUserId, null);
  } finally {
    for (const socket of sockets) socket.close();
    await platform.close();
  }
});

