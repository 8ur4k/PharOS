// What automatic brightness makes of the light: gjs -m test/light_test.js
import {CLEAR, Judge, exponent, learnt, wanted} from '../src/desktop@pharos/lux.js';

const CURVE = [0.42, 0.5, 0.64, 0.86, 1.0, 1.0];
let bad = 0;
const check = (what, fine, seen) => {
    print(`${fine ? 'ok  ' : 'FAIL'} ${what}: ${seen}`);
    bad += !fine;
};
// the readings at which the light became another one
const changes = readings => {
    const judge = new Judge();
    return readings.flatMap((lux, i) => judge.see(lux) ? [[i, Math.round(10 ** judge.light - 1)]] : []);
};
const times = (n, ...lux) => Array.from({length: n}, () => lux).flat();
const steady = [362, 362, 362, 341, 341, 341, 341, 341, 341, 341, 341, 362];      // the MacBook, 28 December 2026
const show = JSON.stringify;

// the sensor of a Mac with a T2, the end of what it says about itself: light in thousandths, the kind of light, colours
const T2 = '05200a0202350045001500250175089501a1020a11080a13088100c0' +
    '0ad10467e1000001550d15002700e1f5057520950181020ad2046701000100550015002740420f00752095018102';
const bytes = hex => Uint8Array.from(hex.match(/../g), pair => parseInt(pair, 16));
check('the MacBook counts in thousandths', exponent(bytes(T2)) === -3, exponent(bytes(T2)));
check('  so its dark room is dark', wanted(CURVE, Math.log10(992 * 10 ** exponent(bytes(T2)) + 1)) < .5, wanted(CURVE, Math.log10(1.992)));
for (const [word, power] of [['5500', 0], ['550e', -2], ['55fe', -2], ['5502', 2]])
    check(`exponent ${word}`, exponent(bytes(T2.replace('550d', word))) === power, exponent(bytes(T2.replace('550d', word))));
check('no light in it', exponent(bytes('0520550d0a73048102')) === 0 && exponent(new Uint8Array()) === 0, 0);

const same = (what, readings, count = 1) => {
    const c = changes(readings);
    check(what, c.length === count, show(c));
    return c;
};
same('constant light, 2400 readings', times(200, ...steady));
same('one wrong high value (seen: 1609)', [...steady, 1609, ...steady]);
same('32257 for two readings', [...steady, 32257, 32257, ...steady]);
same('32257 as the first value', [32257, ...steady]);
same('impossible values', [...steady, NaN, -5, 1e9, Infinity, ...steady]);
same('a hand for four readings', [...steady, 3, 1, 0, 2, ...steady]);
same('noise of 25%', Array.from({length: 5000}, (_x, i) => 300 * (1 + .25 * Math.sin(i * 7.3))));
same('almost dark, as the MacBook sends it', times(300, .992, .362, .992, .341, .992, .992, .362, .341, .341, .341, .341, .341, 1.609));
const off = same('lamp off', [...steady, ...times(20, 4)], 2);
check('  after five readings', off[1][0] - steady.length === 4 && off[1][1] === 4, show(off[1]));
const on = same('lamp on', [...times(12, 4), ...steady], 2);
check('  after three readings', on[1][0] === 14, show(on[1]));
const dusk = changes(Array.from({length: 1800}, (_x, i) => 2000 * 10 ** (-i / 600)));
check('dusk goes in small steps', dusk.length > 10 && dusk.every(([, lux], i) => !i || Math.abs(Math.log10(lux + 1) - Math.log10(dusk[i - 1][1] + 1)) < .3), dusk.length);
const held = new Judge();
steady.forEach(lux => held.see(lux));
check('set by hand: twice the light changes nothing', !times(9, 720).some(lux => held.see(lux, CLEAR)), '720');
check('  four times the light does', times(5, 1500).some(lux => held.see(lux, CLEAR)), '1500');

// learning
const learn = (curve, light, bright) => learnt(curve, light, bright, CURVE);
let falls = 0, away = 0, far = 0;
for (let light = 0; light <= 5.2; light += .13) {
    for (let bright = 0; bright <= 1; bright += .1) {
        const next = learn(CURVE, light, bright), before = wanted(CURVE, light), after = wanted(next, light);
        falls += next.some((c, i) => i && c < next[i - 1] - 1e-9);
        away += (after - before) * (bright - before) < -1e-9;
        far += Math.abs(after - before) > Math.abs(bright - before) / 2 + 1e-9;
    }
}
check('more light is never darker', falls === 0, falls);
check('a wish goes the right way', away === 0, away);
check('  and at most half of it', far === 0, far);
const night = learn(CURVE, .5, .6);
check('a wish for the night leaves the day alone', wanted(night, 3) === wanted(CURVE, 3) && wanted(night, 4) === wanted(CURVE, 4), show(night));
check('once full in the dark: hardly brighter', wanted(learn(CURVE, .3, 1), .3) < wanted(CURVE, .3) + .1, wanted(learn(CURVE, .3, 1), .3));
let full = CURVE;
for (let i = 0; i < 50; i++)
    full = learn(full, .3, 1);
check('fifty times full in the dark: still dims', wanted(full, .3) < .65, wanted(full, .3));
let much = CURVE;
for (let i = 0; i < 1000; i++)
    much = learn(much, i * 1.7 % 5, i * .37 % 1);
check('a thousand wishes', much.every((c, i) => Math.abs(c - CURVE[i]) < .2 + 1e-9 && (!i || c >= much[i - 1])), show(much));
imports.system.exit(bad ? 1 : 0);
