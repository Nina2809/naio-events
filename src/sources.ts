import type { Adapter } from './types.ts';
import { centerRog } from './adapters/center-rog.ts';
import { cankarjevDom } from './adapters/cankarjev-dom.ts';
import { etnoMuzej } from './adapters/etno-muzej.ts';
import { kersnikova } from './adapters/kersnikova.ts';
import { kinodvor } from './adapters/kinodvor.ts';
import { kinoSiska } from './adapters/kino-siska.ts';
import { ljubljanaSi } from './adapters/ljubljana-si.ts';
import { ljubljanskiGrad } from './adapters/ljubljanski-grad.ts';
import { mglc } from './adapters/mglc.ts';
import { mgml } from './adapters/mgml.ts';
import { mladiZmaji } from './adapters/mladi-zmaji.ts';
import { modernaGalerija } from './adapters/moderna-galerija.ts';

/** Priority order: when two sources list the same event, the earlier one is kept. */
export const adapters: Adapter[] = [
  centerRog,
  mglc,
  mgml,
  modernaGalerija,
  kersnikova,
  etnoMuzej,
  ljubljanskiGrad,
  cankarjevDom,
  kinoSiska,
  kinodvor,
  mladiZmaji,
  ljubljanaSi,
];
