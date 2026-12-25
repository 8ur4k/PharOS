// Where the parts of computers lie whose inside is always the same. A computer that is not in here gets no heat map:
// a wrong picture would be worse than none. To add one, open a photograph of it taken straight from above, with
// the hinge or the display at the top, and write down the corners of each part in the pixels of that photograph.
//
// A model has faces that are shown side by side: face (name), frame (its corners in the photograph), and parts, those
// further down in the list lying above the others. A part is [names, x1, y1, x2, y2]; the names are sensors as Apple calls
// them, the warmest counts, or a part of heat.js. "plain" are shapes without a sensor, for finding one's way: before the
// corners stands what they are, "fan", "keys" or, for anything else, "box". A place that no source shows is left out; its temperature is still in the list below.
// Sources: the teardowns and repair guides of iFixit for the Macs, the repair guide of Framework for its laptop.

const {round} = Math;

// the side with the keyboard, in millimetres: the trackpad lies in the middle, a palm rest on each side of it
function keyboard(width, depth, [padWidth, padDepth], keysEnd) {
    const left = round((width - padWidth) / 2), right = left + padWidth, top = keysEnd + 5, side = 16;
    return {
        face: 'top', frame: [0, 0, width, depth],
        plain: [['keys', side + 12, 24, width - side - 12, keysEnd]],
        parts: [
            ['Ts1S', side, 6, width - side, 20],
            ['Ts0P Ts1P', side, top + 4, left - 6, depth - 10], ['Ts0P Ts1P', right + 6, top + 4, width - side, depth - 10],
            ['Ts2S', left, top, right, top + padDepth],
        ],
    };
}

const pro15 = [keyboard(349, 241, [160, 100], 126), {
    face: 'bottom', frame: [68, 82, 1148, 825],
    plain: [['fan', 180, 190, 390, 412], ['fan', 822, 190, 1042, 412]],
    parts: [
        ['bottom', 68, 82, 1148, 825],
        ['battery', 165, 505, 348, 652], ['battery', 115, 655, 342, 778], ['battery', 388, 530, 600, 740],
        ['battery', 614, 530, 824, 740], ['battery', 868, 505, 1050, 652], ['battery', 868, 655, 1096, 780],
        ['TaRC', 88, 420, 160, 650], ['TaLC', 1052, 420, 1125, 650],
        ['Th1H', 178, 138, 400, 205], ['Th2H', 822, 138, 1042, 205],
        ['TGVP', 394, 236, 448, 312], ['TGVP', 478, 168, 552, 218], ['TCVP', 584, 165, 752, 218],
        ['graphics', 462, 224, 552, 314], ['processor', 612, 224, 738, 322], ['memory', 598, 335, 800, 417],
        ['TPCD', 524, 392, 578, 434], ['storage', 95, 268, 172, 388], ['wireless', 772, 262, 808, 330],
        ['TTRD', 115, 197, 170, 264], ['TTLD', 1044, 205, 1098, 266],
    ],
}];

const pro16 = [keyboard(358, 246, [160, 100], 130), {
    face: 'bottom', frame: [30, 57, 1180, 845],
    plain: [['fan', 142, 180, 380, 412], ['fan', 828, 180, 1066, 412]],
    parts: [
        ['bottom', 30, 57, 1180, 845],
        ['battery', 128, 500, 352, 655], ['battery', 90, 660, 332, 810], ['battery', 378, 533, 598, 748],
        ['battery', 612, 533, 836, 748], ['battery', 878, 500, 1085, 655], ['battery', 878, 660, 1122, 810],
        ['TaRC', 50, 415, 122, 650], ['TaLC', 1092, 415, 1160, 650],
        ['Th1H', 143, 118, 385, 185], ['Th2H', 828, 118, 1065, 185],
        ['TGVP', 386, 222, 422, 312], ['TGVP', 465, 143, 545, 176], ['TCVP', 572, 143, 705, 198],
        ['graphics', 430, 186, 550, 303], ['processor', 615, 207, 760, 299], ['memory', 598, 315, 806, 417],
        ['TPCD', 524, 384, 584, 430], ['storage', 1092, 285, 1152, 388], ['wireless', 780, 250, 810, 308],
        ['TTRD', 80, 175, 136, 235], ['TTLD', 1075, 172, 1136, 235],
    ],
}];

const pro13 = [keyboard(304, 212, [134, 83], 118), {
    face: 'bottom', frame: [82, 87, 1125, 815],
    plain: [['fan', 180, 212, 395, 422], ['fan', 815, 212, 1030, 422]],
    parts: [
        ['bottom', 82, 87, 1125, 815],
        ['battery', 180, 520, 328, 760], ['battery', 332, 520, 430, 748], ['battery', 458, 474, 603, 722],
        ['battery', 607, 474, 748, 722], ['battery', 780, 520, 880, 748], ['battery', 886, 520, 1030, 760],
        ['TaRC', 105, 502, 172, 790], ['TaLC', 1038, 502, 1105, 790],
        ['Th1H', 180, 157, 385, 212], ['Th2H', 822, 157, 1028, 212],
        ['TCVP', 495, 188, 737, 220], ['processor', 520, 242, 690, 322], ['memory', 510, 340, 738, 394],
        ['storage', 115, 322, 178, 378], ['storage', 192, 440, 296, 490], ['wireless', 745, 292, 812, 358],
        ['TTRD', 138, 217, 190, 275], ['TTLD', 1022, 222, 1072, 278],
    ],
}];

const pro13ports2 = [keyboard(304, 212, [134, 83], 118), {
    face: 'bottom', frame: [0, 0, 1672, 1166],
    plain: [['fan', 125, 255, 507, 637]],
    parts: [
        ['bottom', 0, 0, 1672, 1166],
        ['battery', 60, 680, 585, 1105], ['battery', 620, 600, 1062, 1080], ['battery', 1090, 680, 1620, 1105],
        ['TaRC', 38, 180, 118, 640], ['TaLC', 1510, 400, 1636, 640],
        ['heatsink', 178, 96, 512, 250], ['TCVP', 672, 162, 967, 207], ['processor', 717, 252, 972, 382],
        ['memory', 752, 427, 972, 505], ['storage', 1167, 377, 1252, 442], ['wireless', 1242, 112, 1312, 192], ['TTLD', 1497, 212, 1572, 287],
    ],
}];

const air13 = [keyboard(304, 212, [121, 81], 118), {
    face: 'bottom', frame: [97, 99, 1118, 808],
    plain: [['fan', 172, 157, 380, 322]],
    parts: [
        ['bottom', 97, 99, 1118, 808],
        ['battery', 190, 327, 400, 707], ['battery', 428, 295, 800, 499], ['battery', 820, 327, 1026, 702],
        ['TaRC', 104, 250, 136, 375], ['TaLC', 1080, 250, 1112, 375],
        ['TCVP', 727, 158, 812, 262], ['processor', 618, 192, 690, 267], ['memory', 563, 167, 614, 278],
        ['storage', 900, 197, 980, 299], ['wireless', 508, 158, 552, 204], ['TTLD', 985, 165, 1040, 227],
    ],
}];

const MODELS = {
    'MacBookPro15,1': pro15, 'MacBookPro15,3': pro15, 'MacBookPro16,1': pro16, 'MacBookPro16,4': pro16,
    'MacBookPro15,2': pro13, 'MacBookPro15,4': pro13ports2, 'MacBookAir8,1': air13, 'MacBookAir8,2': air13,

    'Macmini8,1': [{
        face: 'bottom', frame: [198, 55, 1002, 858],
        plain: [['fan', 428, 180, 745, 500], ['box', 778, 120, 985, 790]],
        parts: [
            ['bottom', 198, 55, 1002, 858],
            ['heatsink', 455, 510, 745, 765], ['TCVP', 528, 218, 591, 497], ['processor', 361, 259, 481, 434], ['memory', 215, 167, 350, 505],
            ['storage', 521, 107, 764, 185], ['TPCD', 509, 536, 599, 622], ['TTLD TTRD', 552, 688, 693, 750], ['wireless', 262, 531, 336, 589],
        ],
    }],

    // seen from the front, without the display
    'iMacPro1,1': [{
        face: 'front', frame: [130, 78, 1088, 733],
        plain: [['box', 130, 638, 1088, 733], ['fan', 398, 195, 552, 349], ['fan', 672, 195, 826, 349]],
        parts: [
            ['TaLC', 185, 165, 268, 625], ['TaRC', 950, 165, 1035, 625],
            ['heatsink', 525, 378, 697, 525], ['processor', 745, 446, 850, 540], ['graphics', 370, 545, 450, 632],
            ['memory', 718, 378, 912, 410], ['memory', 718, 572, 912, 604], ['storage', 534, 560, 578, 632], ['storage', 635, 560, 680, 632],
            ['wireless', 880, 335, 908, 363],
        ],
    }],
};
MODELS['iMac20,1'] = MODELS['iMac20,2'] = [{
    face: 'front', frame: [0, 0, 650, 448],
    plain: [['box', 0, 383, 650, 448]],
    parts: [['heatsink', 262, 192, 377, 243], ['processor', 321, 278, 359, 316], ['graphics', 426, 221, 466, 259], ['wireless', 515, 173, 544, 194]],
}];
// seen from above, without the keyboard
MODELS['Laptop 13 (AMD Ryzen AI 300 Series)'] = [{
    face: 'top', frame: [62, -13, 1145, 822],
    plain: [['fan', 278, 110, 515, 347]],
    parts: [
        ['battery', 165, 515, 1045, 780], ['speakers', 85, 495, 160, 795], ['speakers', 1050, 495, 1130, 795],
        ['heatsink', 278, 50, 515, 105], ['processor', 590, 190, 690, 310], ['memory', 720, 95, 980, 365],
        ['storage', 365, 362, 605, 440], ['wireless', 1010, 355, 1095, 440],
    ],
}];

export const facesOf = product => MODELS[product];
