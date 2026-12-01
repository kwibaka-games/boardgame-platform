import test from 'node:test';
import assert from 'node:assert/strict';

class FakeNode {
  tagName: string;
  className = '';
  textContent = '';
  title = '';
  type = '';
  children: FakeNode[] = [];

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  appendChild(child: FakeNode): FakeNode {
    this.children.push(child);
    return child;
  }

  replaceChildren(): void {
    this.children = [];
  }

  addEventListener(): void {}
}

(globalThis as Record<string, unknown>).document = {
  createElement: (tag: string) => new FakeNode(tag),
};

const { render } = await import('../src/games/kobayakawa/web/kobayakawa.js');

function baseView() {
  return {
    schema: 'kobayakawa-v1',
    status: 'playing',
    phase: 'draw',
    round: 1,
    totalRounds: 5,
    you: { userId: 'u1', seat: 0 },
    youAreSpectator: false,
    turn: 'u1',
    turnName: '玩家1',
    startPlayerId: 'u1',
    startPlayerName: '玩家1',
    players: [
      {
        userId: 'u1',
        name: '玩家1',
        seat: 0,
        chips: 11,
        bet: 0,
        state: 'pending',
        hand: 5,
        hasPredicted: false,
      },
      {
        userId: 'u2',
        name: '玩家2',
        seat: 1,
        chips: 11,
        bet: 0,
        state: 'pending',
        hasPredicted: false,
      },
      {
        userId: 'u3',
        name: '玩家3',
        seat: 2,
        chips: 11,
        bet: 0,
        state: 'pending',
        hasPredicted: false,
      },
    ],
    kobayakawa: 4,
    deckCount: 8,
    discards: [{ byUserId: 'u2', byName: '玩家2', value: 11 }],
    pot: 0,
    currentBet: 0,
    betCap: 3,
    drawn: null,
    yourPrediction: null,
    predictions: [],
    lastRound: null,
    options: {
      draw: true,
      keep: false,
      bet: { canFold: false, amounts: [] },
      predict: { targets: [], amounts: [] },
    },
    log: [{ id: 1, text: '第 1 轮开始。', kind: 'system' }],
  };
}

function collect(root: FakeNode): FakeNode[] {
  const out: FakeNode[] = [];
  const walk = (node: FakeNode) => {
    out.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return out;
}

function renderView(view: Record<string, unknown>) {
  const root = new FakeNode('div');
  render(root as unknown as HTMLElement, { view, onAction: () => {} });
  return collect(root);
}

function hasClass(node: FakeNode, name: string): boolean {
  return node.className.split(/\s+/).includes(name);
}

function texts(nodes: FakeNode[], name: string): string[] {
  return nodes.filter((node) => hasClass(node, name)).map((node) => node.textContent);
}

function buttons(nodes: FakeNode[]): string[] {
  return nodes.filter((node) => node.tagName === 'BUTTON').map((node) => node.textContent);
}

test('观战视图显示所有手牌和观战提示', () => {
  const nodes = renderView({
    ...baseView(),
    you: null,
    youAreSpectator: true,
    players: baseView().players.map((player) => ({
      ...player,
      hand: player.userId === 'u2' ? 8 : player.userId === 'u3' ? 9 : player.hand,
    })),
  });
  const values = texts(nodes, 'kb-card-value');
  assert.ok(values.includes('5'));
  assert.ok(values.includes('8'));
  assert.ok(values.includes('9'));
  assert.ok(texts(nodes, 'kb-hint')[0]?.includes('观战模式'));
  assert.equal(nodes.filter((node) => hasClass(node, 'kb-controls')).length, 0);
});

test('玩家视图隐藏对手手牌', () => {
  const nodes = renderView(baseView());
  const values = texts(nodes, 'kb-card-value');
  assert.ok(values.includes('5'));
  assert.ok(values.includes('9') === false);
  assert.ok(values.includes('?'));
  assert.equal(texts(nodes, 'kb-card-mark').filter((text) => text === '小早川').length, 1);
  assert.ok(texts(nodes, 'kb-hint')[0]?.includes('轮到你抽牌'));
});

test('开局视图立即在“你的手牌”中显示自己的牌与筹码', () => {
  const nodes = renderView(baseView());
  const hero = nodes.find((node) => hasClass(node, 'kb-hero'));
  assert.ok(hero);
  const myCard = collect(hero).find((node) => hasClass(node, 'kb-mycard'));
  assert.ok(myCard);
  assert.ok(
    collect(myCard).some(
      (node) => hasClass(node, 'kb-card-value') && node.textContent === '5',
    ),
  );
  assert.ok(
    collect(hero).some((node) => hasClass(node, 'kb-mycard-label') && node.textContent === '你的手牌'),
  );
  assert.ok(collect(hero).some((node) => node.textContent === '11'));
});

test('抽牌阶段提供抽牌和更换小早川按钮', () => {
  const nodes = renderView(baseView());
  const labels = buttons(nodes);
  assert.ok(labels.includes('抽一张牌'));
  assert.ok(labels.includes('更换小早川'));
});

test('抽到牌后显示两张牌并要求保留一张', () => {
  const nodes = renderView({
    ...baseView(),
    drawn: 7,
    options: {
      draw: false,
      keep: true,
      bet: { canFold: false, amounts: [] },
      predict: { targets: [], amounts: [] },
    },
  });
  assert.ok(texts(nodes, 'kb-hint')[0]?.includes('你抽到了 7'));
  const labels = buttons(nodes);
  assert.ok(labels.includes('保留原手牌'));
  assert.ok(labels.includes('保留新牌'));
  assert.ok(texts(nodes, 'kb-card-value').includes('7'));
});

test('下注阶段显示跟注、加注和退出按钮', () => {
  const view = baseView();
  view.phase = 'betting';
  view.players[0] = {
    ...view.players[0]!,
    state: 'active',
    bet: 1,
    chips: 5,
  };
  view.players[1] = { ...view.players[1]!, state: 'active', bet: 1, chips: 5 };
  view.currentBet = 2;
  view.pot = 2;
  view.options = {
    draw: false,
    keep: false,
    bet: { canFold: true, amounts: [1, 2] },
    predict: { targets: [], amounts: [] },
  };
  const nodes = renderView(view);
  const labels = buttons(nodes);
  assert.ok(labels.includes('跟注 1 枚'));
  assert.ok(labels.includes('加注至 3 枚'));
  assert.ok(labels.includes('退出本轮'));
});

test('预测阶段只显示参战目标并保持预测内容隐藏', () => {
  const view = baseView();
  view.phase = 'prediction';
  view.players[0] = { ...view.players[0]!, state: 'folded' };
  view.players[1] = { ...view.players[1]!, state: 'active' };
  view.players[2] = { ...view.players[2]!, state: 'active' };
  view.options = {
    draw: false,
    keep: false,
    bet: { canFold: false, amounts: [] },
    predict: { targets: ['u2', 'u3'], amounts: [1, 2, 3] },
  };
  const nodes = renderView(view);
  assert.ok(texts(nodes, 'kb-hint')[0]?.includes('预测胜者'));
  const labels = buttons(nodes);
  assert.ok(labels.some((label) => label.includes('玩家2')));
  assert.ok(labels.some((label) => label.includes('玩家3')));
  assert.ok(labels.some((label) => label.includes('确认预测')));
  assert.equal(nodes.filter((node) => hasClass(node, 'kb-prediction')).length, 0);
});

test('上一轮结果会公开参战者手牌与预测结果', () => {
  const view = baseView();
  view.lastRound = {
    round: 1,
    kobayakawa: 4,
    pot: 4,
    winnerUserId: 'u2',
    winnerName: '玩家2',
    players: [
      { userId: 'u1', name: '玩家1', hand: 6, score: 10, isLowest: true, bet: 2 },
      { userId: 'u2', name: '玩家2', hand: 10, score: 10, isLowest: false, bet: 2 },
    ],
    predictions: [
      {
        userId: 'u3',
        name: '玩家3',
        targetUserId: 'u2',
        targetName: '玩家2',
        amount: 2,
        correct: true,
      },
    ],
  };
  const nodes = renderView(view);
  assert.ok(texts(nodes, 'kb-result').length >= 1);
  assert.ok(texts(nodes, 'kb-result-score').some((text) => text.includes('小早川')));
  assert.ok(texts(nodes, 'kb-prediction')[0]?.includes('猜中'));
});

test('终局结果按筹码排序并标出赢家', () => {
  const view = baseView();
  view.status = 'finished';
  view.phase = 'finished';
  view.turn = null;
  view.result = {
    winners: ['u2'],
    reason: 'most_chips',
    rounds: 5,
    chips: [
      { userId: 'u1', name: '玩家1', chips: 8 },
      { userId: 'u2', name: '玩家2', chips: 12 },
      { userId: 'u3', name: '玩家3', chips: 10 },
    ],
  };
  const nodes = renderView(view);
  const strong = nodes.find((node) => node.tagName === 'STRONG');
  assert.ok(strong?.textContent.includes('玩家2 获胜'));
  const rows = nodes.filter((node) => hasClass(node, 'kb-final-row'));
  assert.equal(rows.length, 3);
  assert.ok(hasClass(rows[0]!, 'winner'));
  assert.equal(rows[0]!.children[1]?.textContent, '12 枚');
});
