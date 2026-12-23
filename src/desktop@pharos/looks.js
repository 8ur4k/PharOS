// Two separate identities, not one inverted palette.
const V = [0.62, 0.36, 1.0], P = [1.0, 0.55, 0.92];

export const LOOKS = {
    dark: {
        bar:    {tint: [0.075, 0.030, 0.135, 0.46], saturation: 1.55, lift: 0.015, rim: 0.62, rimColor: [0.80, 0.58, 1.0], bevel: 13, shadow: 0.34, blur: 26},
        menu:   {tint: [0.070, 0.028, 0.125, 0.68], saturation: 1.70, lift: 0.010, rim: 0.66, rimColor: [0.82, 0.60, 1.0], bevel: 24, shadow: 0.50, blur: 52},
        dock:   {tint: [0.100, 0.045, 0.180, 0.36], saturation: 1.60, lift: 0.020, rim: 0.70, rimColor: [0.86, 0.62, 1.0], bevel: 20, shadow: 0.42, blur: 28},
        window: {tint: [0.058, 0.026, 0.105, 0.60], saturation: 1.55, lift: 0.0,   rim: 0.0,  rimColor: V, bevel: 1, shadow: 0, blur: 70},
    },
    light: {
        bar:    {tint: [1.00, 0.965, 1.00, 0.40], saturation: 1.50, lift: 0.03, rim: 0.95, rimColor: [1.0, 0.97, 1.0], bevel: 13, shadow: 0.13, blur: 26},
        menu:   {tint: [0.985, 0.950, 1.00, 0.76], saturation: 1.60, lift: 0.03, rim: 0.95, rimColor: [1.0, 0.97, 1.0], bevel: 24, shadow: 0.20, blur: 52},
        dock:   {tint: [1.00, 0.960, 1.00, 0.34], saturation: 1.55, lift: 0.03, rim: 1.0,  rimColor: [1.0, 0.97, 1.0], bevel: 20, shadow: 0.18, blur: 28},
        window: {tint: [0.985, 0.960, 1.00, 0.58], saturation: 1.45, lift: 0.02, rim: 0.0,  rimColor: P, bevel: 1, shadow: 0, blur: 70},
    },
};
