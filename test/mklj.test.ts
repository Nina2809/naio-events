import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseMkljDay } from '../src/adapters/mklj.ts';
import { normalize } from '../src/rules.ts';

const page = readFileSync(new URL('./fixtures/mklj-day.html', import.meta.url), 'utf8');
const source = { id: 'mklj', name: 'Mestna knjižnica Ljubljana', homepage: 'https://www.mklj.si/dogodki/' };
const window = { from: '2026-12-01', to: '2027-01-15' };

describe('MKLJ day page', () => {
  const { events, parseErrors } = parseMkljDay(page, '2026-12-03');
  const results = new Map(events.map((e) => [e.title, normalize(e, source, window)]));

  it('reads every card with a type and audience tag, and counts the rest as parse errors', () => {
    assert.equal(events.length, 7);
    assert.equal(parseErrors, 1);
    const talk = events.find((e) => e.title.startsWith('Pogovor'))!;
    assert.equal(talk.time, '18:00');
    assert.equal(talk.endTime, '19:30');
    assert.equal(talk.typeTag, 'Pogovor');
    assert.deepEqual(talk.audienceTags, ['Odrasli']);
    assert.match(talk.venue!, /Otona Župančiča/);
  });

  it('keeps the adult and young-adult events with the mapped category, free (library)', () => {
    const kept = (title: string) => {
      const r = results.get(title);
      assert.ok(r && typeof r === 'object', `${title} should be kept, got ${String(r)}`);
      return r;
    };
    assert.equal(kept('Pogovor z avtorico romana Zima').category, 'reading');
    assert.equal(kept('Fermentirana zelenjava za začetnike').category, 'culinary');
    assert.equal(kept('Izdelava voščilnic').category, 'creative');
    assert.equal(kept('Projekcija dokumentarnega filma o Plečniku').category, 'reading');
    const talk = kept('Pogovor z avtorico romana Zima');
    assert.equal(talk.isFree, true);
    assert.equal(talk.priceText, 'Free (library)');
  });

  it("drops children's, family-only, seniors-only and story-time events", () => {
    assert.equal(results.get('Zimska ura pravljic'), 'audience');
    assert.equal(results.get('Lego delavnica'), 'audience');
    assert.equal(results.get('Bralna skupina'), 'audience');
  });
});
