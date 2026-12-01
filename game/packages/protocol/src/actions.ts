import type { CardUid, MonoColor, PlayerId, SkillId } from './types.js';

export type PromptKind =
  | 'TURN_ACTION'
  | 'CHOOSE_COLOR'
  | 'CHOOSE_TARGET'
  | 'CHOOSE_CARDS'
  | 'RESPOND_CHALLENGE'
  | 'RESPOND_WUXIE'
  | 'RESPOND_NANMAN'
  | 'RESPOND_SUBSTITUTE'
  | 'RESPOND_YES_NO'
  | 'REORDER_CARDS'
  | 'RESPOND_PREVENT_WIN';

export interface BasePrompt {
  id: string;
  kind: PromptKind;
  playerId: PlayerId;
  title: string;
  description: string;
  sourceEventId?: string;
  sourceEffectId?: string;
  canPass: boolean;
  timeoutMs?: number;
}

export interface TurnActionPrompt extends BasePrompt {
  kind: 'TURN_ACTION';
  playableCardUids: CardUid[];
  playableCombos: Array<{
    comboId: string;
    label: string;
    cardUids: CardUid[];
    asSlug: string;
  }>;
  activatableSkills: Array<{
    skillId: SkillId;
    name: string;
    desc: string;
  }>;
  canDraw: boolean;
  canDeclareWushuang: boolean;
}

export interface ChooseColorPrompt extends BasePrompt {
  kind: 'CHOOSE_COLOR';
  allowedColors: MonoColor[];
}

export interface ChooseTargetPrompt extends BasePrompt {
  kind: 'CHOOSE_TARGET';
  eligiblePlayerIds: PlayerId[];
  minCount: number;
  maxCount: number;
}

export interface ChooseCardsPrompt extends BasePrompt {
  kind: 'CHOOSE_CARDS';
  eligibleCardUids: CardUid[];
  minCount: number;
  maxCount: number;
  purpose: string;
  /** When selecting face-down cards from another player (e.g. 甘宁【奇袭】), identifies that player. */
  blindTargetId?: PlayerId;
}

export interface RespondChallengePrompt extends BasePrompt {
  kind: 'RESPOND_CHALLENGE';
  penalty: number;
  playableCardUids: CardUid[];
  playableCombos: Array<{
    comboId: string;
    label: string;
    cardUids: CardUid[];
    asSlug: string;
  }>;
  activatableSkills: Array<{
    skillId: SkillId;
    name: string;
    desc: string;
  }>;
}

export interface RespondWuxiePrompt extends BasePrompt {
  kind: 'RESPOND_WUXIE';
  targetTrickName: string;
  targetPlayerId: PlayerId;
  isCurrentlyCanceled: boolean;
  wuxieCardUids: CardUid[];
}

export interface RespondNanmanPrompt extends BasePrompt {
  kind: 'RESPOND_NANMAN';
  requiredColor: MonoColor;
  playableShaUids: CardUid[];
  activatableSkills: Array<{
    skillId: SkillId;
    name: string;
    desc: string;
  }>;
}

export interface RespondSubstitutePrompt extends BasePrompt {
  kind: 'RESPOND_SUBSTITUTE';
  requesterId: PlayerId;
  skillId: SkillId;
  requestedSlug: 'shan' | 'sha';
  requiredColor?: MonoColor;
  eligibleCardUids: CardUid[];
}

export interface RespondYesNoPrompt extends BasePrompt {
  kind: 'RESPOND_YES_NO';
  yesLabel: string;
  noLabel: string;
  contextData?: Record<string, unknown>;
}

export interface ReorderCardsPrompt extends BasePrompt {
  kind: 'REORDER_CARDS';
  cards: Array<{ uid: CardUid; nameCn: string; baseColor: string; assetWebp1x: string }>;
}

export interface RespondPreventWinPrompt extends BasePrompt {
  kind: 'RESPOND_PREVENT_WIN';
  winningPlayerId: PlayerId;
  activatableSkills: Array<{
    skillId: SkillId;
    name: string;
    desc: string;
  }>;
  usableCardUids: CardUid[];
}

export type PendingPrompt =
  | TurnActionPrompt
  | ChooseColorPrompt
  | ChooseTargetPrompt
  | ChooseCardsPrompt
  | RespondChallengePrompt
  | RespondWuxiePrompt
  | RespondNanmanPrompt
  | RespondSubstitutePrompt
  | RespondYesNoPrompt
  | ReorderCardsPrompt
  | RespondPreventWinPrompt;

export type ClientAction =
  | {
      type: 'PLAY_CARD';
      playerId: PlayerId;
      cardUid: CardUid;
      asSlug?: string;
      chosenColor?: MonoColor;
      targetIds?: PlayerId[];
      promptId?: string;
    }
  | {
      type: 'PLAY_COMBO';
      playerId: PlayerId;
      cardUids: CardUid[];
      asSlug: string;
      chosenColor?: MonoColor;
      targetIds?: PlayerId[];
      promptId?: string;
    }
  | {
      type: 'DRAW_CARD';
      playerId: PlayerId;
      promptId?: string;
    }
  | {
      type: 'ACTIVATE_SKILL';
      playerId: PlayerId;
      skillId: SkillId;
      cardUids?: CardUid[];
      targetIds?: PlayerId[];
      chosenColor?: MonoColor;
      extra?: Record<string, unknown>;
      promptId?: string;
    }
  | {
      type: 'RESPOND_COLOR';
      playerId: PlayerId;
      promptId: string;
      color: MonoColor;
    }
  | {
      type: 'RESPOND_TARGETS';
      playerId: PlayerId;
      promptId: string;
      targetIds: PlayerId[];
    }
  | {
      type: 'RESPOND_CARDS';
      playerId: PlayerId;
      promptId: string;
      cardUids: CardUid[];
    }
  | {
      type: 'RESPOND_YES_NO';
      playerId: PlayerId;
      promptId: string;
      choice: boolean;
    }
  | {
      type: 'RESPOND_REORDER';
      playerId: PlayerId;
      promptId: string;
      orderedCardUids: CardUid[];
    }
  | {
      type: 'PASS';
      playerId: PlayerId;
      promptId: string;
    }
  | {
      type: 'DECLARE_WUSHUANG';
      playerId: PlayerId;
    }
  | {
      type: 'CATCH_WUSHUANG';
      playerId: PlayerId;
      targetId: PlayerId;
    };
