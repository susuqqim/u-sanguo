import type {
  CardInstance,
  ChooseCardsPrompt,
  ChooseTargetPrompt,
  ClientAction,
  MaskedStateView,
  PlayerId,
  RespondChallengePrompt,
  RespondNanmanPrompt,
  RespondPreventWinPrompt,
  RespondSubstitutePrompt,
  RespondWuxiePrompt,
  RespondYesNoPrompt,
  TurnActionPrompt,
} from '@u3k/protocol';

import { pickBestColor, pickBestTargets, scoreCardToPlay } from './heuristics.js';

export type BotDifficulty = 'easy' | 'normal' | 'hard';

type PlayableCombo = TurnActionPrompt['playableCombos'][number];

function findPlayer(view: MaskedStateView, playerId: PlayerId) {
  return view.players.find((player) => player.id === playerId) ?? null;
}

function ownHand(view: MaskedStateView, selfId: PlayerId): CardInstance[] {
  return findPlayer(view, selfId)?.visibleHand ?? [];
}

function ownHandCount(view: MaskedStateView, selfId: PlayerId): number {
  const self = findPlayer(view, selfId);
  if (!self) return 0;
  return self.visibleHand?.length ?? self.handCount;
}

function findCard(hand: CardInstance[], uid: string): CardInstance | null {
  return hand.find((card) => card.uid === uid) ?? null;
}

function resolveCards(hand: CardInstance[], uids: string[]): CardInstance[] {
  const cards: CardInstance[] = [];
  for (const uid of uids) {
    const card = findCard(hand, uid);
    if (card) cards.push(card);
  }
  return cards;
}

function comboScore(
  view: MaskedStateView,
  botId: PlayerId,
  hand: CardInstance[],
  combo: PlayableCombo,
): number {
  let total = 0;
  for (const uid of combo.cardUids) {
    const card = findCard(hand, uid);
    total += card ? scoreCardToPlay(view, card, botId) : 0;
  }
  return total;
}

function pickBestCombo(
  view: MaskedStateView,
  botId: PlayerId,
  hand: CardInstance[],
  combos: PlayableCombo[],
  difficulty: BotDifficulty,
): { combo: PlayableCombo; score: number } | null {
  if (combos.length === 0 || difficulty === 'easy') return null;

  let best: { combo: PlayableCombo; score: number } | null = null;
  for (const combo of combos) {
    // Only consider combos whose cards are actually in hand.
    if (!combo.cardUids.every((uid) => findCard(hand, uid) !== null)) continue;
    const score = comboScore(view, botId, hand, combo);
    if (!best || score > best.score) best = { combo, score };
  }
  return best;
}

function pickBestCard(
  view: MaskedStateView,
  botId: PlayerId,
  cards: CardInstance[],
  difficulty: BotDifficulty,
): CardInstance | null {
  if (cards.length === 0) return null;

  let best = cards[0]!;
  let bestScore = scoreCardToPlay(view, best, botId);
  for (const card of cards.slice(1)) {
    const score = scoreCardToPlay(view, card, botId);
    if (score > bestScore) {
      best = card;
      bestScore = score;
    }
  }

  if (difficulty === 'easy') {
    // Easy bots shed their least valuable playable card instead of the best one.
    let worst = cards[0]!;
    let worstScore = scoreCardToPlay(view, worst, botId);
    for (const card of cards.slice(1)) {
      const score = scoreCardToPlay(view, card, botId);
      if (score < worstScore) {
        worst = card;
        worstScore = score;
      }
    }
    return worst;
  }

  return best;
}

/**
 * Out-of-turn "无双" actions. These are legal at any time and are checked
 * before the pending prompt: a bot protects its own last card first, then
 * pounces on any opponent sitting on an undeclared single card.
 */
export function chooseOutOfTurnBotAction(
  view: MaskedStateView,
  botId: PlayerId,
): ClientAction | null {
  if (view.phase !== 'playing' || view.winner !== null) return null;

  const self = findPlayer(view, botId);
  if (!self || self.hasLeftGame) return null;

  if (self.handCount === 1 && !self.wushuangDeclared) {
    return { type: 'DECLARE_WUSHUANG', playerId: botId };
  }

  const vulnerable = view.players.find(
    (player) =>
      player.id !== botId &&
      !player.hasLeftGame &&
      player.wushuangVulnerable === true &&
      !player.wushuangDeclared &&
      player.handCount === 1,
  );
  if (vulnerable) {
    return { type: 'CATCH_WUSHUANG', playerId: botId, targetId: vulnerable.id };
  }

  return null;
}

function chooseTurnAction(
  view: MaskedStateView,
  botId: PlayerId,
  prompt: TurnActionPrompt,
  difficulty: BotDifficulty,
): ClientAction {
  const hand = ownHand(view, botId);
  const handCount = ownHandCount(view, botId);
  const declared = findPlayer(view, botId)?.wushuangDeclared === true;

  const playable = resolveCards(hand, prompt.playableCardUids);
  const single = pickBestCard(view, botId, playable, difficulty);
  const comboCandidate = pickBestCombo(
    view,
    botId,
    hand,
    prompt.playableCombos,
    difficulty,
  );

  // Last card + declared 【无双】 = immediate win; any playable card does it.
  if (single && handCount === 1 && declared) {
    return { type: 'PLAY_CARD', playerId: botId, cardUid: single.uid, promptId: prompt.id };
  }

  // 华佗【青囊】：自己回合手牌中有 >= 2 张与基准色同色的牌，或无牌可出时发动，视同打出同色【桃】批量弃牌或免摸牌。
  const baseColor = view.baseCard.effectiveColor;
  const hasQingnang = prompt.activatableSkills.some((skill) => skill.skillId === 'huatuo.qingnang');
  if (hasQingnang && baseColor !== null && difficulty !== 'easy') {
    const sameColorCount = hand.filter((card) => card.baseColor === baseColor).length;
    if (sameColorCount >= 2 || (!single && !comboCandidate)) {
      return {
        type: 'ACTIVATE_SKILL',
        playerId: botId,
        skillId: 'huatuo.qingnang',
        promptId: prompt.id,
      };
    }
  }

  const singleScore = single ? scoreCardToPlay(view, single, botId) : Number.NEGATIVE_INFINITY;
  const comboSweepsHand = comboCandidate
    ? handCount === comboCandidate.combo.cardUids.length
    : false;
  const comboFinalScore =
    comboCandidate === null
      ? Number.NEGATIVE_INFINITY
      : comboCandidate.score + (comboSweepsHand ? 900 : 0);

  if (comboCandidate && comboFinalScore >= singleScore) {
    return {
      type: 'PLAY_COMBO',
      playerId: botId,
      cardUids: [...comboCandidate.combo.cardUids],
      asSlug: comboCandidate.combo.asSlug,
      promptId: prompt.id,
    };
  }

  if (single) {
    return { type: 'PLAY_CARD', playerId: botId, cardUid: single.uid, promptId: prompt.id };
  }

  if (comboCandidate) {
    return {
      type: 'PLAY_COMBO',
      playerId: botId,
      cardUids: [...comboCandidate.combo.cardUids],
      asSlug: comboCandidate.combo.asSlug,
      promptId: prompt.id,
    };
  }

  if (prompt.canDraw) {
    return { type: 'DRAW_CARD', playerId: botId, promptId: prompt.id };
  }

  return { type: 'PASS', playerId: botId, promptId: prompt.id };
}

function chooseTargets(
  view: MaskedStateView,
  botId: PlayerId,
  prompt: ChooseTargetPrompt,
): ClientAction {
  const maxCount = Math.max(0, Math.min(prompt.maxCount, prompt.eligiblePlayerIds.length));
  const minCount = Math.max(0, Math.min(prompt.minCount, maxCount));
  const desired = minCount > 0 ? minCount : Math.min(1, maxCount);

  const targets = pickBestTargets(view, botId, prompt.eligiblePlayerIds, desired).slice(
    0,
    maxCount,
  );

  // Guarantee the lower bound even if the ranking had to drop self-targets.
  if (targets.length < minCount) {
    for (const id of prompt.eligiblePlayerIds) {
      if (targets.length >= minCount) break;
      if (!targets.includes(id)) targets.push(id);
    }
  }

  return { type: 'RESPOND_TARGETS', playerId: botId, promptId: prompt.id, targetIds: targets };
}

function chooseCards(
  view: MaskedStateView,
  botId: PlayerId,
  prompt: ChooseCardsPrompt,
): ClientAction {
  const eligible = [...prompt.eligibleCardUids];
  const maxCount = Math.max(0, Math.min(prompt.maxCount, eligible.length));
  const minCount = Math.max(0, Math.min(prompt.minCount, maxCount));

  let chosen: string[];
  if (prompt.purpose === 'jiu_followup_sha') {
    // Follow up 酒 with a same-colour 杀 whenever possible: shedding another
    // card is always good in UNO and it upgrades the play to 酒杀.
    chosen = eligible.slice(0, Math.min(1, maxCount));
  } else if (prompt.purpose === 'tao_discard' || prompt.purpose === 'qingnang_tao_discard') {
    // 【桃】 lets us discard any number of same-colour cards: dump them all.
    chosen = eligible.slice(0, maxCount);
  } else if (prompt.purpose === 'qixi_blind_discard' && eligible.length > 0) {
    // 甘宁【奇袭】暗牌点选：按回合数确定性挑选一个暗牌槽位。
    const picked = eligible[view.turnNumber % eligible.length]!;
    chosen = [picked];
  } else if (minCount > 0) {
    chosen = eligible.slice(0, Math.min(minCount, maxCount));
  } else {
    // A pass is within range and costs nothing.
    chosen = [];
  }

  // Clearance for the count-reduction prompts should respect the lower bound.
  if (chosen.length === 0 && minCount > 0) {
    chosen = eligible.slice(0, minCount);
  }

  return {
    type: 'RESPOND_CARDS',
    playerId: botId,
    promptId: prompt.id,
    cardUids: chosen,
  };
}

function chooseChallengeResponse(
  view: MaskedStateView,
  botId: PlayerId,
  prompt: RespondChallengePrompt,
  difficulty: BotDifficulty,
): ClientAction {
  const hand = ownHand(view, botId);
  const comboCandidate = pickBestCombo(view, botId, hand, prompt.playableCombos, difficulty);
  if (comboCandidate) {
    return {
      type: 'PLAY_COMBO',
      playerId: botId,
      cardUids: [...comboCandidate.combo.cardUids],
      asSlug: comboCandidate.combo.asSlug,
      promptId: prompt.id,
    };
  }

  // 酒杀 / 危机四伏 / 闪 are all listed as playable; answering avoids the
  // penalty draw and keeps pressure on the rest of the table.
  const playable = resolveCards(hand, prompt.playableCardUids);
  const card = pickBestCard(view, botId, playable, difficulty);
  if (card) {
    return { type: 'PLAY_CARD', playerId: botId, cardUid: card.uid, promptId: prompt.id };
  }

  // Defensive fallbacks so a bot never sends PASS when a mandatory response exists.
  const fallbackCombo = prompt.playableCombos[0];
  if (fallbackCombo) {
    return {
      type: 'PLAY_COMBO',
      playerId: botId,
      cardUids: [...fallbackCombo.cardUids],
      asSlug: fallbackCombo.asSlug,
      promptId: prompt.id,
    };
  }
  const fallbackUid = prompt.playableCardUids[0];
  if (fallbackUid) {
    return { type: 'PLAY_CARD', playerId: botId, cardUid: fallbackUid, promptId: prompt.id };
  }

  // Ask same-faction allies via 刘备【激将】 / 曹操【护驾】 before taking penalty.
  const rescueSkill = prompt.activatableSkills.find(
    (skill) => skill.skillId === 'liubei.jijiang' || skill.skillId === 'caocao.hujia',
  );
  if (rescueSkill) {
    return { type: 'ACTIVATE_SKILL', playerId: botId, skillId: rescueSkill.skillId, promptId: prompt.id };
  }

  return { type: 'PASS', playerId: botId, promptId: prompt.id };
}

function chooseWuxieResponse(
  botId: PlayerId,
  prompt: RespondWuxiePrompt,
): ClientAction {
  const harmsSelf = prompt.targetPlayerId === botId && !prompt.isCurrentlyCanceled;
  const wuxieUid = prompt.wuxieCardUids[0];
  if (harmsSelf && wuxieUid !== undefined) {
    return {
      type: 'RESPOND_CARDS',
      playerId: botId,
      promptId: prompt.id,
      cardUids: [wuxieUid],
    };
  }
  return { type: 'PASS', playerId: botId, promptId: prompt.id };
}

function chooseNanmanResponse(
  view: MaskedStateView,
  botId: PlayerId,
  prompt: RespondNanmanPrompt,
): ClientAction {
  const hand = ownHand(view, botId);
  const playable = resolveCards(hand, prompt.playableShaUids);
  const card = pickBestCard(view, botId, playable, 'normal');
  if (card) {
    return { type: 'PLAY_CARD', playerId: botId, cardUid: card.uid, promptId: prompt.id };
  }
  const fallbackUid = prompt.playableShaUids[0];
  if (fallbackUid) {
    return { type: 'PLAY_CARD', playerId: botId, cardUid: fallbackUid, promptId: prompt.id };
  }
  return { type: 'PASS', playerId: botId, promptId: prompt.id };
}

function chooseSubstituteResponse(
  view: MaskedStateView,
  botId: PlayerId,
  prompt: RespondSubstitutePrompt,
): ClientAction {
  const self = findPlayer(view, botId);
  const uid = prompt.eligibleCardUids[0];

  // Substituting sheds our own card; only worth it when that card wins the game.
  if (uid !== undefined && self?.handCount === 1 && self.wushuangDeclared) {
    return {
      type: 'RESPOND_CARDS',
      playerId: botId,
      promptId: prompt.id,
      cardUids: [uid],
    };
  }

  if (prompt.canPass) {
    return { type: 'PASS', playerId: botId, promptId: prompt.id };
  }

  if (uid !== undefined) {
    return {
      type: 'RESPOND_CARDS',
      playerId: botId,
      promptId: prompt.id,
      cardUids: [uid],
    };
  }

  return { type: 'PASS', playerId: botId, promptId: prompt.id };
}

function chooseYesNoResponse(
  view: MaskedStateView,
  botId: PlayerId,
  prompt: RespondYesNoPrompt,
): ClientAction {
  let choice = true;

  if (prompt.sourceEffectId === 'huatuo.qingnang') {
    const targetId =
      typeof prompt.contextData?.targetId === 'string' ? prompt.contextData.targetId : null;
    if (targetId === botId) {
      choice = true;
    } else if (view.mode === 'identity_team' && targetId) {
      const self = findPlayer(view, botId);
      const target = findPlayer(view, targetId);
      choice = Boolean(self?.camp && target?.camp && self.camp === target.camp);
    } else {
      // Do not waste limited 【青囊】 giving opponents a free 【桃】 in UNO mode.
      choice = false;
    }
  }

  return {
    type: 'RESPOND_YES_NO',
    playerId: botId,
    promptId: prompt.id,
    choice,
  };
}

function choosePreventWin(
  botId: PlayerId,
  prompt: RespondPreventWinPrompt,
): ClientAction {
  if (prompt.winningPlayerId === botId) {
    return { type: 'PASS', playerId: botId, promptId: prompt.id };
  }

  const skill = prompt.activatableSkills[0];
  if (skill) {
    return {
      type: 'ACTIVATE_SKILL',
      playerId: botId,
      skillId: skill.skillId,
      cardUids: [...prompt.usableCardUids],
      promptId: prompt.id,
    };
  }

  return { type: 'PASS', playerId: botId, promptId: prompt.id };
}

/**
 * Choose the bot's next action from its own masked view only.
 *
 * Returns `null` when the bot has nothing to do (no pending prompt for it and
 * no legal out-of-turn 无双 action).
 */
export function chooseBotAction(
  view: MaskedStateView,
  botId: PlayerId,
  difficulty: BotDifficulty = 'normal',
): ClientAction | null {
  const outOfTurn = chooseOutOfTurnBotAction(view, botId);
  if (outOfTurn) return outOfTurn;

  const prompt = view.pendingPrompt;
  if (!prompt || prompt.playerId !== botId) return null;

  switch (prompt.kind) {
    case 'TURN_ACTION':
      return chooseTurnAction(view, botId, prompt, difficulty);

    case 'CHOOSE_COLOR':
      return {
        type: 'RESPOND_COLOR',
        playerId: botId,
        promptId: prompt.id,
        color: pickBestColor(view, botId, prompt.allowedColors),
      };

    case 'CHOOSE_TARGET':
      return chooseTargets(view, botId, prompt);

    case 'CHOOSE_CARDS':
      return chooseCards(view, botId, prompt);

    case 'RESPOND_CHALLENGE':
      return chooseChallengeResponse(view, botId, prompt, difficulty);

    case 'RESPOND_WUXIE':
      return chooseWuxieResponse(botId, prompt);

    case 'RESPOND_NANMAN':
      return chooseNanmanResponse(view, botId, prompt);

    case 'RESPOND_SUBSTITUTE':
      return chooseSubstituteResponse(view, botId, prompt);

    case 'RESPOND_YES_NO':
      return chooseYesNoResponse(view, botId, prompt);

    case 'REORDER_CARDS':
      return {
        type: 'RESPOND_REORDER',
        playerId: botId,
        promptId: prompt.id,
        orderedCardUids: prompt.cards.map((card) => card.uid),
      };

    case 'RESPOND_PREVENT_WIN':
      return choosePreventWin(botId, prompt);

    default:
      return null;
  }
}
