// The art, as the <rect> elements of its SVG files. Coordinates are in art pixels.
import paper from './hands/paper.svg?raw';
import rock from './hands/rock.svg?raw';
import scissors from './hands/scissors.svg?raw';
import type { Move } from './client.ts';

const rects = (svg: string) => svg.match(/<rect[^>]*>/g)!.join('');

export const HANDS: Record<Move, string> = { ROCK: rects(rock), PAPER: rects(paper), SCISSORS: rects(scissors) };

// Every hand starts at (12, 8).
export const LEFT = 12;
export const TOP = 8;
export const HEIGHT = 14;
export const WIDTHS: Record<Move, number> = { ROCK: 10, PAPER: 13, SCISSORS: 13 };
