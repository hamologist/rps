// Turns a snapshot into names and sentences.
import type { Move, PlayerView, Snapshot } from './client.ts';

export const MOVES: Move[] = ['ROCK', 'PAPER', 'SCISSORS'];
export const MOVE_NAMES: Record<Move, string> = { ROCK: 'Rock', PAPER: 'Paper', SCISSORS: 'Scissors' };

const BEATS: Record<Move, Move> = { ROCK: 'SCISSORS', PAPER: 'ROCK', SCISSORS: 'PAPER' };

export const USERNAME_HINT = 'Use 1 to 32 letters, numbers, dots, dashes or underscores.';

export function usernameProblem(name: string): string | null {
  if (/^[A-Za-z0-9_.-]{1,32}$/.test(name)) {
    return null;
  }
  return /\s/.test(name) ? `Spaces aren't allowed. ${USERNAME_HINT}` : USERNAME_HINT;
}

export const me = (snapshot: Snapshot) => (snapshot.you === 'HOST' ? snapshot.host : snapshot.guest)!;
export const opponent = (snapshot: Snapshot) => (snapshot.you === 'HOST' ? snapshot.guest : snapshot.host);

export const hasResult = (snapshot: Snapshot) => snapshot.game_state !== 'WAITING_FOR_MOVES';

export function issuedRematch(snapshot: Snapshot): 'me' | 'opponent' | null {
  if (snapshot.status !== 'HOST_ISSUED_REMATCH' && snapshot.status !== 'GUEST_ISSUED_REMATCH') {
    return null;
  }
  return snapshot.status === `${snapshot.you}_ISSUED_REMATCH` ? 'me' : 'opponent';
}

export function winner(snapshot: Snapshot): 'me' | 'opponent' | null {
  if (snapshot.game_state !== 'HOST_WON' && snapshot.game_state !== 'GUEST_WON') {
    return null;
  }
  return snapshot.game_state === `${snapshot.you}_WON` ? 'me' : 'opponent';
}

// Splits `alice#0007` into `alice` and `#0007`.
export function splitName(player: PlayerView): [name: string, number: string] {
  const at = player.display_name.lastIndexOf('#');
  return [player.display_name.slice(0, at), player.display_name.slice(at)];
}

// What to call the opponent in a sentence.
export function opponentName(snapshot: Snapshot): string {
  const them = opponent(snapshot);
  if (!them) {
    return 'Your opponent';
  }
  const [short] = splitName(them);
  return short === splitName(me(snapshot))[0] ? them.display_name : short;
}

export function resultHeading(snapshot: Snapshot): string {
  switch (winner(snapshot)) {
    case 'me': return 'You win!';
    case 'opponent': return `${opponentName(snapshot)} wins!`;
    default: return "It's a draw!";
  }
}

export function resultDetail(snapshot: Snapshot): string {
  const mine = me(snapshot).move;
  const theirs = opponent(snapshot)?.move;
  if (!mine || !theirs) {
    return '';
  }
  if (mine === theirs) {
    return `You both picked ${MOVE_NAMES[mine].toLowerCase()}.`;
  }
  const [winning, losing] = BEATS[mine] === theirs ? [mine, theirs] : [theirs, mine];
  return `${MOVE_NAMES[winning]} beats ${MOVE_NAMES[losing].toLowerCase()}.`;
}

// The server doesn't count rounds, but every finished one is in the score.
export function roundLine(snapshot: Snapshot): string {
  const { draws } = snapshot;
  const finished = me(snapshot).wins + (opponent(snapshot)?.wins ?? 0) + draws;
  const round = `Round ${hasResult(snapshot) ? finished : finished + 1}`;
  return draws === 0 ? round : `${round} · ${draws} ${draws === 1 ? 'draw' : 'draws'}`;
}

export function finalScore(snapshot: Snapshot): string {
  const mine = me(snapshot).wins;
  const theirs = opponent(snapshot)?.wins ?? 0;
  if (mine + theirs + snapshot.draws === 0) {
    return '';
  }
  const verdict = mine > theirs ? 'You won!' : mine < theirs ? `${opponentName(snapshot)} won.` : 'It was a tie.';
  return `The final score was ${mine} to ${theirs}. ${verdict}`;
}

// What to tell a screen reader about a change that the person may not have
// caused. `declined` is whether the opponent just turned down a rematch.
export function describeChange(before: Snapshot, after: Snapshot, declined: boolean): string {
  const name = opponentName(after);
  const news: string[] = [];

  if (after.status === 'ACTIVE') {
    if (before.status === 'WAITING_FOR_GUEST_TO_JOIN') {
      news.push(`${name} joined the game. Make your move.`);
    } else if (hasResult(before)) {
      news.push('The next round has started. Make your move.');
    } else if (opponent(after)?.locked_in && !opponent(before)?.locked_in) {
      news.push(`${name} is ready.`);
    }
  }
  if (before.status === 'ACTIVE' && hasResult(after)) {
    const score = `The score is you ${me(after).wins}, ${name} ${opponent(after)?.wins ?? 0}, draws ${after.draws}.`;
    news.push(resultHeading(after), resultDetail(after), score);
  }
  if (issuedRematch(after) === 'opponent' && issuedRematch(before) !== 'opponent') {
    news.push(`${name} wants a rematch.`);
  }
  if (declined) {
    news.push(`${name} declined the rematch.`);
  }
  return news.join(' ');
}
