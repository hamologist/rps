import { describe, expect, it } from 'vitest';
import {
  close, declineRematch, join, newState, parseMove, playMove, rematch, resolve, visibleMove, type State,
} from '../server/rules.ts';

const active = join(newState());
const complete = playMove(playMove(active, 'HOST', 'ROCK'), 'GUEST', 'SCISSORS');
const code = (code: string) => expect.objectContaining({ code });

describe('resolve', () => {
  it.each([
    ['ROCK', 'ROCK', 'DRAW'],
    ['ROCK', 'PAPER', 'GUEST_WON'],
    ['ROCK', 'SCISSORS', 'HOST_WON'],
    ['PAPER', 'ROCK', 'HOST_WON'],
    ['PAPER', 'PAPER', 'DRAW'],
    ['PAPER', 'SCISSORS', 'GUEST_WON'],
    ['SCISSORS', 'ROCK', 'GUEST_WON'],
    ['SCISSORS', 'PAPER', 'HOST_WON'],
    ['SCISSORS', 'SCISSORS', 'DRAW'],
  ] as const)('%s against %s is %s', (host, guest, result) => {
    expect(resolve(host, guest)).toBe(result);
  });
});

it('only accepts real moves', () => {
  expect(parseMove('PAPER')).toBe('PAPER');
  for (const bad of ['rock', '', 'PENDING', undefined, null, 1]) {
    expect(() => parseMove(bad)).toThrow(code('invalid_move'));
  }
});

it('only lets a guest join once', () => {
  expect(active.status).toBe('ACTIVE');
  expect(() => join(active)).toThrow(code('invalid_state'));
});

it('counts wins and draws', () => {
  expect(complete).toMatchObject({ status: 'COMPLETE', result: 'HOST_WON', wins: { HOST: 1, GUEST: 0 }, draws: 0 });
  const second = rematch(rematch(complete, 'HOST'), 'GUEST');
  const drawn = playMove(playMove(second, 'GUEST', 'PAPER'), 'HOST', 'PAPER');
  expect(drawn).toMatchObject({ status: 'COMPLETE', result: 'DRAW', wins: { HOST: 1, GUEST: 0 }, draws: 1 });
});

it('rejects moves that are too early, too late or repeated', () => {
  expect(() => playMove(newState(), 'HOST', 'ROCK')).toThrow(code('invalid_state'));
  expect(() => playMove(complete, 'HOST', 'ROCK')).toThrow(code('invalid_state'));
  expect(() => playMove(playMove(active, 'HOST', 'ROCK'), 'HOST', 'PAPER')).toThrow(code('already_locked_in'));
});

it('starts a rematch once both players agree', () => {
  const asked = rematch(complete, 'GUEST');
  expect(asked.status).toBe('GUEST_ISSUED_REMATCH');
  expect(() => rematch(asked, 'GUEST')).toThrow(code('rematch_already_issued'));
  expect(rematch(asked, 'HOST')).toEqual({ ...active, wins: { HOST: 1, GUEST: 0 } });
  expect(() => rematch(active, 'HOST')).toThrow(code('invalid_state'));
});

it('lets only the opponent decline a rematch', () => {
  const asked = rematch(complete, 'HOST');
  expect(declineRematch(asked, 'GUEST')).toEqual(complete);
  expect(() => declineRematch(asked, 'HOST')).toThrow(code('invalid_state'));
  expect(() => declineRematch(complete, 'HOST')).toThrow(code('invalid_state'));
});

it("hides the opponent's move until the round is over", () => {
  const waiting = playMove(active, 'GUEST', 'PAPER');
  expect(visibleMove(waiting, 'HOST', 'GUEST')).toBeNull();
  expect(visibleMove(waiting, 'GUEST', 'GUEST')).toBe('PAPER');
  expect(visibleMove(complete, 'HOST', 'GUEST')).toBe('SCISSORS');
  const closed: State = close(complete);
  expect(closed.status).toBe('CLOSED');
  expect(visibleMove(closed, 'GUEST', 'HOST')).toBe('ROCK');
});
