// What automatic brightness makes of the light: gjs -m test/light_test.js
import {Judge, learnt, wanted} from '../src/desktop@pharos/lux.js';

const CURVE = [0.28, 0.36, 0.46, 0.64, 1.0, 1.0];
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
same('almost dark, 1 to 2 lux: settles once', times(300, 1, 2, 1, 1, 2, 2), 2);
const off = same('lamp off', [...steady, ...times(20, 4)], 2);
check('  after five readings', off[1][0] - steady.length === 4 && off[1][1] === 4, show(off[1]));
const on = same('lamp on', [...times(12, 4), ...steady], 2);
check('  after three readings', on[1][0] === 14, show(on[1]));
const dusk = changes(Array.from({length: 1800}, (_x, i) => 2000 * 10 ** (-i / 600)));
check('dusk goes in small steps', dusk.length > 10 && dusk.every(([, lux], i) => !i || Math.abs(Math.log10(lux + 1) - Math.log10(dusk[i - 1][1] + 1)) < .25), dusk.length);

// learning
let worst = 0, falls = 0;
for (let light = 0; light <= 5.2; light += .13) {
    for (let bright = 0; bright <= 1; bright += .1) {
        const next = learnt(CURVE, light, bright);
        worst = Math.max(worst, Math.abs(wanted(next, light) - bright));
        falls += next.some((c, i) => i && c < next[i - 1] - 1e-9);
    }
}
check('a wish is met exactly', worst < 1e-9, worst);
check('more light is never darker', falls === 0, falls);
const night = learnt(CURVE, .5, .5);
check('a wish for the night leaves the day alone', wanted(night, 3) === wanted(CURVE, 3) && wanted(night, 4) === wanted(CURVE, 4), show(night));
let much = CURVE;
for (let i = 0; i < 1000; i++)
    much = learnt(much, i * 1.7 % 5, i * .37 % 1);
check('a thousand wishes', much.every(Number.isFinite) && Math.max(...much.map(Math.abs)) < 5, show(much));
imports.system.exit(bad ? 1 : 0);
