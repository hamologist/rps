// The rules of rock-paper-scissors: rounds, scores, rematches and who can see
// which move. Nothing in here knows about Cloudflare, storage or connections.

const MOVES = ['ROCK', 'PAPER', 'SCISSORS'] as const;
export type Move = (typeof MOVES)[number];

export type Seat = 'HOST' | 'GUEST';

export type Status =
  | 'WAITING_FOR_GUEST_TO_JOIN'
  | 'ACTIVE'
  | 'COMPLETE'
  | 'HOST_ISSUED_REMATCH'
  | 'GUEST_ISSUED_REMATCH'
  | 'CLOSED';

export type Result = 'WAITING_FOR_MOVES' | 'DRAW' | 'HOST_WON' | 'GUEST_WON';

export interface State {
  status: Status;
  result: Result;
  moves: Record<Seat, Move | null>;
  wins: Record<Seat, number>;
  draws: number;
}

// An action the rules don't allow. `code` is part of the API.
export class RuleError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

const invalidState = () => new RuleError('invalid_state', 'action not allowed in the current game status');

const BEATS: Record<Move, Move> = { ROCK: 'SCISSORS', SCISSORS: 'PAPER', PAPER: 'ROCK' };

export const otherSeat = (seat: Seat): Seat => (seat === 'HOST' ? 'GUEST' : 'HOST');

export function newState(): State {
  return {
    status: 'WAITING_FOR_GUEST_TO_JOIN',
    result: 'WAITING_FOR_MOVES',
    moves: { HOST: null, GUEST: null },
    wins: { HOST: 0, GUEST: 0 },
    draws: 0,
  };
}

export function parseMove(value: unknown): Move {
  const move = MOVES.find((name) => name === value);
  if (!move) {
    throw new RuleError('invalid_move', 'move must be ROCK, PAPER or SCISSORS');
  }
  return move;
}

export function resolve(host: Move, guest: Move): Result {
  if (host === guest) {
    return 'DRAW';
  }
  return BEATS[host] === guest ? 'HOST_WON' : 'GUEST_WON';
}

export function join(state: State): State {
  if (state.status !== 'WAITING_FOR_GUEST_TO_JOIN') {
    throw invalidState();
  }
  return { ...state, status: 'ACTIVE' };
}

export function playMove(state: State, seat: Seat, move: Move): State {
  if (state.status !== 'ACTIVE') {
    throw invalidState();
  }
  if (state.moves[seat]) {
    throw new RuleError('already_locked_in', 'you have already locked in a move this round');
  }
  const moves = { ...state.moves, [seat]: move };
  if (!moves.HOST || !moves.GUEST) {
    return { ...state, moves };
  }
  const result = resolve(moves.HOST, moves.GUEST);
  return {
    status: 'COMPLETE',
    result,
    moves,
    wins: {
      HOST: state.wins.HOST + (result === 'HOST_WON' ? 1 : 0),
      GUEST: state.wins.GUEST + (result === 'GUEST_WON' ? 1 : 0),
    },
    draws: state.draws + (result === 'DRAW' ? 1 : 0),
  };
}

function rematchIssuer({ status }: State): Seat | null {
  switch (status) {
    case 'HOST_ISSUED_REMATCH':
      return 'HOST';
    case 'GUEST_ISSUED_REMATCH':
      return 'GUEST';
    default:
      return null;
  }
}

// Asks for a rematch, or accepts the opponent's, which makes the game ACTIVE.
export function rematch(state: State, seat: Seat): State {
  if (state.status === 'COMPLETE') {
    return { ...state, status: seat === 'HOST' ? 'HOST_ISSUED_REMATCH' : 'GUEST_ISSUED_REMATCH' };
  }
  const issuer = rematchIssuer(state);
  if (!issuer) {
    throw invalidState();
  }
  if (issuer === seat) {
    throw new RuleError('rematch_already_issued', 'you have already issued a rematch');
  }
  return { ...state, status: 'ACTIVE', result: 'WAITING_FOR_MOVES', moves: { HOST: null, GUEST: null } };
}

export function declineRematch(state: State, seat: Seat): State {
  if (rematchIssuer(state) !== otherSeat(seat)) {
    throw invalidState();
  }
  return { ...state, status: 'COMPLETE' };
}

export function close(state: State): State {
  return { ...state, status: 'CLOSED' };
}

// The opponent's move is hidden until the round is over.
export function visibleMove(state: State, viewer: Seat, owner: Seat): Move | null {
  return viewer !== owner && state.status === 'ACTIVE' ? null : state.moves[owner];
}
