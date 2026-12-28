// The light around the computer: where its sensor is, when the light has really changed, and how bright a screen somebody
// wants in it. Nothing in here touches the shell; login@pharos/ambient.js does that.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio._promisify(Gio.File.prototype, 'load_contents_async');

const DEVICES = '/sys/bus/iio/devices';
const MOST = 200000;                // lux; full sun has about 120000
const LAST = 5, ENOUGH = 3;         // readings that are kept, and how many of them brighter light needs
const SAME = .2;                    // so much on the scale below is still the same light, a factor of 1.6
export const CLEAR = .5;            // so much is clearly another one, a factor of 3
const REACH = 1.5;                  // how far a wish spreads to darker and brighter light
const ONE = .08, ALL = .2;          // how far one wish and all of them together can take the curve from ours
const ILLUMINANCE = 0x04d1, INPUT = 0x80, USAGE = 0x08, EXPONENT = 0x54;    // words of a HID report descriptor

const number = path => Number(new TextDecoder().decode(GLib.file_get_contents(path)[1]));

// A sensor that speaks HID says itself which power of ten it counts in. Linux heeds that only if it knows the code of the
// unit too, and the one in Macs with a T2 has another code: it counts in thousandths, and Linux calls them lux.
export function exponent(descriptor) {
    let power = 0, usage;
    for (let i = 0; i < descriptor.length;) {
        const head = descriptor[i], size = [0, 1, 2, 4][head & 3], kind = head & 0xfc;
        const value = descriptor.slice(i + 1, i + 1 + size).reduce((sum, byte, n) => sum + byte * 256 ** n, 0);
        if (kind === EXPONENT)
            power = value > 15 ? value - 256 : value > 7 ? value - 16 : value;
        else if (kind === USAGE)
            usage = value % 0x10000;
        else if (kind === INPUT && usage === ILLUMINANCE)
            return power;
        i += 1 + size;
    }
    return 0;
}

// Read directly: iio-sensor-proxy answers only once the light changes, and the first it tells can be a made-up value.
// Returns what reads the sensor in lux, or null if there is none.
export function lightSensor() {
    if (!GLib.file_test(DEVICES, GLib.FileTest.IS_DIR))
        return null;
    for (const info of Gio.File.new_for_path(DEVICES).enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null)) {
        const device = `${DEVICES}/${info.get_name()}`, start = `${device}/in_illuminance_`, ready = GLib.file_test(`${start}input`, GLib.FileTest.EXISTS);
        if (!ready && !GLib.file_test(`${start}raw`, GLib.FileTest.EXISTS))
            continue;
        let [offset, scale] = ['offset', 'scale'].map((what, usual) => !ready && GLib.file_test(start + what, GLib.FileTest.EXISTS) ? number(start + what) : usual);
        const words = `${device}/../../report_descriptor`;
        if (!ready && scale === 1 && GLib.file_test(words, GLib.FileTest.EXISTS))
            scale = 10 ** exponent(GLib.file_get_contents(words)[1]);
        const file = Gio.File.new_for_path(start + (ready ? 'input' : 'raw'));
        return async stop => (Number(new TextDecoder().decode((await file.load_contents_async(stop))[0])) + offset) * scale;
    }
    return null;
}

let known;
export const hasLight = () => (known ??= !!lightSensor());

// Eyes tell light apart by factors, so 0, 9, 99, 999 … lux are 0, 1, 2, 3 … here
const scaled = lux => Math.log10(lux + 1);

// Decides when the light is another one. A few wrong readings, a hand or a shadow passing by change nothing.
export class Judge {
    constructor() {
        this._last = [];
        this.light = null;          // what the screen follows now
    }

    // a new reading; true if the light is another one from now on, which it is once it differs by more than "band"
    see(lux, band = SAME) {
        if (!(lux >= 0 && lux <= MOST))
            return false;
        const now = scaled(lux), {_last: last, light} = this;
        last.push(now);
        if (last.length > LAST)
            last.shift();
        this.sure = light !== null && Math.abs(now - light) <= band;
        if (last.length < ENOUGH)
            return false;
        // brighter: most of them are; darker: all of them are; the first time the one in the middle counts
        const nth = [...last].sort((a, b) => b - a)[light === null ? 1 : ENOUGH - 1];
        if (light !== null && nth <= light + band && !(last.length === LAST && Math.max(...last) < light - band))
            return false;
        this.light = nth;
        return true;
    }
}

// What the eye makes of the power of the lamp behind the screen, both from 0 to 1, and back
export const seen = power => Math.cbrt(power);
export const power = bright => bright ** 3;

// curve: how bright the screen should look at 0, 1, 2 … on the scale above; it never falls
export function wanted(curve, light) {
    const n = Math.min(Math.floor(light), curve.length - 2);
    return Math.min(Math.max(curve[n] + (curve[n + 1] - curve[n]) * (light - n), 0), 1);
}

// The curve after a wish for "bright" at this light: half the way there and only a little, never far from "ours", so that no wish can make
// the screen deaf to the light. Light close to it goes along, light far from it stays as it was.
export function learnt(curve, light, bright, ours) {
    const n = Math.min(Math.floor(light), curve.length - 2), part = light - n;
    const weight = curve.map((_c, i) => Math.max(1 - Math.abs(i - light) / REACH, 0));
    const step = Math.min(Math.max((bright - wanted(curve, light)) / 2, -ONE), ONE) / (weight[n] * (1 - part) + weight[n + 1] * part);
    const next = curve.map((c, i) => c + step * weight[i]);
    if (next[n] > next[n + 1])
        next[n] = next[n + 1] = (next[n] + next[n + 1]) / 2;
    for (let i = n + 2; i < next.length; i++)
        next[i] = Math.max(next[i], next[i - 1]);
    for (let i = n - 1; i >= 0; i--)
        next[i] = Math.min(next[i], next[i + 1]);
    return next.map((c, i) => Math.min(Math.max(c, ours[i] - ALL), ours[i] + ALL));
}
