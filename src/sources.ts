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
import { cvetlicarna } from './adapters/cvetlicarna.ts';
import { festivalLjubljana } from './adapters/festival-ljubljana.ts';
import { kinoteka } from './adapters/kinoteka.ts';
import { mklj } from './adapters/mklj.ts';
import { stozice } from './adapters/stozice.ts';
import { molDecember } from './adapters/mol-december.ts';

/** Priority order: when two sources list the same event, the earlier one is kept. */
export const adapters: Adapter[] = [
  mklj,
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
  festivalLjubljana,
  cvetlicarna,
  stozice,
  kinoteka,
  // December v Ljubljani: the MOL article, with Visit Ljubljana's square pages for times (UPDATES-3 §1.2).
  molDecember,
];
