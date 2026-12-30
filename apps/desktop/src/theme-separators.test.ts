import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const css = readFileSync(join(process.cwd(), 'src/index.css'), 'utf8');
const oledBlock = css.slice(css.indexOf(':root.theme-oled {')).split('}')[0];

const DIVIDER = /--divider: var\(--border\)(?: \/ ([\d.]+))?;/;

const readColor = (name: string): number[] => {
    const [hue, saturation, lightness] = oledBlock
        .match(new RegExp(`--${name}: ([\\d.]+) ([\\d.]+)% ([\\d.]+)%;`))!
        .slice(1)
        .map(Number);
    const amplitude = (saturation / 100) * Math.min(lightness / 100, 1 - lightness / 100);
    return [0, 8, 4].map((offset) => {
        const position = (offset + hue / 30) % 12;
        return lightness / 100 - amplitude * Math.max(-1, Math.min(position - 3, 9 - position, 1));
    });
};

const luminance = (color: number[]): number => {
    const [red, green, blue] = color.map((channel) => (
        channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    ));
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};

it('keeps the lines between tasks visible in the OLED theme', () => {
    const opacity = Number((oledBlock.match(DIVIDER) ?? css.match(DIVIDER))![1] ?? 1);
    const background = readColor('background');
    const separator = readColor('border').map((channel, index) => channel * opacity + background[index] * (1 - opacity));
    const contrast = (luminance(separator) + 0.05) / (luminance(background) + 0.05);
    expect(contrast).toBeGreaterThanOrEqual(1.2);
});
