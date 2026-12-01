import type { GeneralPlugin } from '@u3k/engine';
import { ZHANGLIAO_GENERAL } from './zhangliao.js';
import { XIAHOUDUN_GENERAL } from './xiahoudun.js';
import { WEIYAN_GENERAL } from './weiyan.js';
import { PANGDE_GENERAL } from './pangde.js';
import { JIAXU_GENERAL } from './jiaxu.js';
import { LUXUN_GENERAL } from './luxun.js';
import { ZHOUYU_GENERAL } from './zhouyu.js';
import { GANNING_GENERAL } from './ganning.js';

export {
  ZHANGLIAO_GENERAL,
  XIAHOUDUN_GENERAL,
  WEIYAN_GENERAL,
  PANGDE_GENERAL,
  JIAXU_GENERAL,
  LUXUN_GENERAL,
  ZHOUYU_GENERAL,
  GANNING_GENERAL,
};

export const ALL_BASE_GENERALS: GeneralPlugin[] = [
  ZHANGLIAO_GENERAL,
  XIAHOUDUN_GENERAL,
  WEIYAN_GENERAL,
  PANGDE_GENERAL,
  JIAXU_GENERAL,
  LUXUN_GENERAL,
  ZHOUYU_GENERAL,
  GANNING_GENERAL,
];
