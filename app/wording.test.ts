import { describe, expect, it } from 'vitest';
import type { Move, Snapshot } from './client.ts';
import {
  describeChange, finalScore, opponentName, resultDetail, resultHeading, roundLine, usernameProblem,
} from './wording.ts';

// As alice sees it, unless `you` says otherwise.
function snapshot(changes: Partial<Snapshot> = {}): Snapshot {
  return {
    game_id: 'g', status: 'ACTIVE', game_state: 'WAITING_FOR_MOVES', you: 'HOST',
    host: { player_id: 'a', display_name: 'alice#0007', connected: true, locked_in: false, move: null, wins: 0 },
    guest: { player_id: 'b', display_name: 'bob#4120', connected: true, locked_in: false, move: null, wins: 0 },
    draws: 0,
    ...changes,
  };
}

function finished(host: Move, guest: Move, game_state: Snapshot['game_state']): Snapshot {
  const result = snapshot({ status: 'COMPLETE', game_state });
  Object.assign(result.host, { locked_in: true, move: host, wins: game_state === 'HOST_WON' ? 1 : 0 });
  Object.assign(result.guest!, { locked_in: true, move: guest, wins: game_state === 'GUEST_WON' ? 1 : 0 });
  result.draws = game_state === 'DRAW' ? 1 : 0;
  return result;
}

describe('describeChange', () => {
  it('reports that the opponent is ready, but not our own move', () => {
    const ready = snapshot();
    ready.guest!.locked_in = true;
    expect(describeChange(snapshot(), ready, false)).toBe('bob is ready.');
    expect(describeChange({ ...snapshot(), you: 'GUEST' }, { ...ready, you: 'GUEST' }, false)).toBe('');
  });

  it('reports the result and the score', () => {
    const news = describeChange(snapshot({ you: 'GUEST' }), { ...finished('PAPER', 'ROCK', 'HOST_WON'), you: 'GUEST' }, false);
    expect(news).toBe('alice wins! Paper beats rock. The score is you 0, alice 1, draws 0.');
  });

  it('reports a friend joining, a new round and rematches', () => {
    expect(describeChange(snapshot({ status: 'WAITING_FOR_GUEST_TO_JOIN', guest: null }), snapshot(), false))
      .toBe('bob joined the game. Make your move.');
    const complete = finished('ROCK', 'ROCK', 'DRAW');
    const asked = { ...complete, status: 'GUEST_ISSUED_REMATCH' as const };
    expect(describeChange(complete, asked, false)).toBe('bob wants a rematch.');
    expect(describeChange(asked, snapshot({ draws: 1 }), false)).toBe('The next round has started. Make your move.');
    expect(describeChange(asked, complete, true)).toBe('bob declined the rematch.');
  });

  it('reports a rematch that was asked for during the reveal', () => {
    const asked = { ...finished('ROCK', 'PAPER', 'GUEST_WON'), status: 'GUEST_ISSUED_REMATCH' as const };
    expect(describeChange(snapshot(), asked, false)).toMatch(/^bob wins! .* bob wants a rematch\.$/);
  });
});

it('tells players with the same name apart', () => {
  const same = snapshot();
  same.guest!.display_name = 'alice#0042';
  expect(opponentName(same)).toBe('alice#0042');
  expect(opponentName(snapshot())).toBe('bob');
});

it('words results from both sides', () => {
  const lost = { ...finished('ROCK', 'PAPER', 'GUEST_WON'), draws: 2 };
  expect(resultHeading(lost)).toBe('bob wins!');
  expect(resultHeading({ ...lost, you: 'GUEST' })).toBe('You win!');
  expect(resultDetail(lost)).toBe('Paper beats rock.');
  expect(resultDetail({ ...lost, you: 'GUEST' })).toBe('Paper beats rock.');
  expect(resultDetail(finished('SCISSORS', 'SCISSORS', 'DRAW'))).toBe('You both picked scissors.');
  expect(resultDetail(finished('SCISSORS', 'PAPER', 'HOST_WON'))).toBe('Scissors beats paper.');
  expect(finalScore(lost)).toBe('The final score was 0 to 1. bob won.');
  expect(finalScore(snapshot())).toBe('');
});

it('counts rounds', () => {
  expect(roundLine(snapshot())).toBe('Round 1');
  expect(roundLine(finished('ROCK', 'PAPER', 'GUEST_WON'))).toBe('Round 1');
  expect(roundLine(snapshot({ draws: 2 }))).toBe('Round 3 · 2 draws');
});

it('explains bad usernames', () => {
  expect(usernameProblem('a.b-C_1')).toBeNull();
  expect(usernameProblem('a b')).toMatch(/^Spaces/);
  expect(usernameProblem('')).not.toBeNull();
  expect(usernameProblem('x'.repeat(33))).not.toBeNull();
});
