// Decides which screen to show. All game state comes from the latest snapshot
// sent by the server.
import {
  codeOf, createGame, createPlayer, GameClient, leaveGame, ServerError, verifyGame, verifyPlayer,
  type Move, type Snapshot, type Status,
} from './client.ts';
import {
  closedSeats, forgetSeat, holdSeat, letGoOfSeat, rememberSeat, savedGame, savedInvite, savedPlayer,
  takeInviteFromAddress, type Credentials, type Player, type Seat,
} from './storage.ts';
import {
  describeChange, hasResult, issuedRematch, me, opponent, opponentName, USERNAME_HINT, usernameProblem,
} from './wording.ts';

export type Screen =
  | { name: 'loading' }
  | { name: 'username'; host: string | null; expired: boolean } // `host` is who invited us
  | { name: 'game' }
  // A game from a closed tab
  | { name: 'resume'; seat: Seat }
  // An invite that would end the current game
  | { name: 'switch'; player: Player; game: Credentials }
  | { name: 'over'; reason: 'left' | 'you_left' | 'ended' | 'expired' }
  | { name: 'bad_invite'; reason: 'full' | 'ended' | 'not_found' }
  | { name: 'other_tab' }
  | { name: 'unreachable' };

// The screens for a game in progress.
export type View =
  | 'waiting' | 'choosing' | 'locked' | 'reveal'
  | 'result' | 'rematch_asked' | 'rematch_offered' | 'rematch_declined';

// Both moves are in, and the hands count down before showing them.
interface Reveal {
  before: Snapshot;
  after: Snapshot;
  // How many of REVEAL_WORDS have been reached.
  step: number;
}

export const REVEAL_WORDS = ['', 'Rock…', 'Paper…', 'Scissors…', 'Shoot!'];
export const SHOOT = REVEAL_WORDS.length - 1;
const REVEAL_BEAT = 500; // the same as one `lift` in Arm.svelte
const REVEAL_LENGTH = 2900;

interface Target extends Credentials {
  invite: boolean;
}

export const EXPIRED = 'Your session expired because you were away for too long.';

// Hides the flicker of an opponent who is only reloading.
const OFFLINE_DELAY = 2000;

// `null` if the game doesn't exist.
async function statusOf(game: Credentials): Promise<Status | null> {
  try {
    return (await verifyGame(game)).status;
  } catch (error) {
    if (error instanceof ServerError && error.status === 401) {
      return null;
    }
    throw error;
  }
}

const isOver = (status: Status | null) => status === null || status === 'CLOSED';

// Ends a game for both players. Fine if it has ended already.
async function endGame(player: Player, game: Credentials) {
  try {
    await leaveGame(player, game);
  } catch (error) {
    // An expired player can't end their game, which expires by itself.
    if (codeOf(error) !== 'invalid_credentials' && !isOver(await statusOf(game))) {
      throw error;
    }
  }
}

export class Game {
  screen = $state.raw<Screen>({ name: 'loading' });
  snapshot = $state.raw<Snapshot | null>(null);
  // The move that is picked but not locked in.
  pick = $state<Move | null>(null);
  reveal = $state.raw<Reveal | null>(null);
  // Waiting for the server, so nothing else may be sent.
  busy = $state(false);
  online = $state(false);
  opponentOffline = $state(false);
  usernameError = $state<string | null>(null);
  // For screen readers
  announcement = $state('');

  view: View = $derived.by(() => {
    const { snapshot } = this;
    if (this.reveal) {
      return 'reveal';
    }
    switch (snapshot?.status) {
      case 'ACTIVE':
        return me(snapshot).locked_in ? 'locked' : 'choosing';
      case 'COMPLETE':
        return this.#declined ? 'rematch_declined' : 'result';
      case 'HOST_ISSUED_REMATCH':
      case 'GUEST_ISSUED_REMATCH':
        return issuedRematch(snapshot) === 'me' ? 'rematch_asked' : 'rematch_offered';
      default:
        return 'waiting';
    }
  });
  // Changes when the person is looking at something new.
  key = $derived(this.screen.name === 'game' ? `${this.snapshot?.game_id} ${this.view}` : this.screen.name);
  // Whether game buttons work.
  ready = $derived(this.online && !this.busy);

  #declined = $state(false);
  #offlineTimer: number | undefined;
  #revealTimers: number[] = [];
  // What to show after a reveal, if the opponent leaves during it.
  #afterReveal: Screen | null = null;
  // Counts fresh starts, so that work begun before the latest one can tell.
  #run = 0;

  #client = new GameClient<Target>({
    chooseGame: () => this.#chooseGame(),
    joined: ({ id, secret, invite }, snapshot) => {
      savedGame.set({ id, secret });
      if (invite) {
        savedInvite.clear();
      }
      holdSeat(savedPlayer.get()!);
      this.#receive(snapshot);
    },
    rejected: ({ invite }, code) => {
      if (invite) {
        const reasons = { game_full: 'full', game_closed: 'ended' } as const;
        this.#rejectInvite(reasons[code as keyof typeof reasons] ?? 'not_found');
      } else {
        this.#endGame('ended');
      }
    },
    event: (type, payload) => {
      if (type === 'game::state') {
        this.#receive(payload);
      } else if (type === 'game::closed') {
        this.#endGame('left');
      } else if (type === 'game::opponent_disconnected') {
        this.#opponentDropped();
      }
      // The other events are always followed by a snapshot, or by a close code,
      // that says the same thing.
    },
    dropped: () => {
      if (this.online) {
        this.online = false;
        this.#announce('Connection lost. Reconnecting…');
      }
      this.busy = false;
    },
    unreachable: () => this.#show({ name: 'unreachable' }),
    signedOut: () => {
      this.#forgetPlayer();
      this.#forgetSnapshot();
      this.#askForUsername(true);
    },
    replaced: () => {
      letGoOfSeat();
      this.#show({ name: 'other_tab' });
    },
    expired: () => this.#endGame('expired'),
  });

  // Call once, when the page opens.
  open() {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        this.#client.wake();
      }
    });
    window.addEventListener('online', () => this.#client.wake());
    // Pasting an invite into a tab that has the page open doesn't reload it.
    window.addEventListener('hashchange', () => {
      if (takeInviteFromAddress()) {
        this.start();
      }
    });
    takeInviteFromAddress();
    this.start();
  }

  // Starting up

  async start() {
    const run = ++this.#run;
    this.#client.stop();
    letGoOfSeat();
    this.#forgetSnapshot();
    this.#show({ name: 'loading' });
    await this.#attempt(run, async () => {
      if (await this.#settleGames(run)) {
        return;
      }
      const player = savedPlayer.get();
      if (!player) {
        await this.#askForUsername();
        return;
      }
      try {
        await verifyPlayer(player);
      } catch (error) {
        if (!(error instanceof ServerError) || error.status !== 401) {
          throw error;
        }
        if (run === this.#run) {
          this.#forgetPlayer();
          await this.#askForUsername(true);
        }
        return;
      }
      if (run === this.#run) {
        this.#client.enter(player);
      }
    });
  }

  // Works out which game this tab is for, when there is more than one or the tab
  // is new. Returns whether that has been dealt with, usually by asking.
  async #settleGames(run: number): Promise<boolean> {
    const invite = savedInvite.get();
    const player = savedPlayer.get();
    const game = savedGame.get();
    const seats = await closedSeats();
    const invitedSeat = invite && seats.find((seat) => seat.game.id === invite.id && seat.game.secret === invite.secret);
    if (run !== this.#run) {
      return true;
    }

    if (invite && player && game && invite.id !== game.id) {
      const [current, next] = await Promise.all([statusOf(game), invitedSeat ? null : statusOf(invite)]);
      if (run !== this.#run) {
        return true;
      }
      if (!invitedSeat && next !== 'WAITING_FOR_GUEST_TO_JOIN') {
        this.#rejectInvite(next === null ? 'not_found' : next === 'CLOSED' ? 'ended' : 'full');
        return true;
      }
      if (!isOver(current) && current !== 'WAITING_FOR_GUEST_TO_JOIN') {
        this.#show({ name: 'switch', player, game });
        return true;
      }
      // Nobody has joined our own game, so there is nothing to ask about.
      if (current === 'WAITING_FOR_GUEST_TO_JOIN') {
        await endGame(player, game);
        if (run !== this.#run) {
          return true;
        }
      }
      forgetSeat(player);
      savedGame.clear();
    }

    if (invitedSeat) {
      savedInvite.clear();
      this.#takeSeat(invitedSeat);
    } else if (!invite && !player) {
      for (const seat of seats) {
        const status = await statusOf(seat.game);
        if (run !== this.#run) {
          return true;
        }
        if (!isOver(status)) {
          this.#show({ name: 'resume', seat });
          return true;
        }
        forgetSeat(seat.player);
      }
    }
    return false;
  }

  #takeSeat({ player, game }: Seat) {
    savedPlayer.set(player);
    savedGame.set(game);
  }

  #forgetPlayer() {
    const player = savedPlayer.get();
    if (player) {
      forgetSeat(player);
    }
    letGoOfSeat();
    savedPlayer.clear();
    savedGame.clear();
  }

  async #askForUsername(expired = false) {
    const run = this.#run;
    const invite = savedInvite.get();
    this.usernameError = null;
    await this.#attempt(run, async () => {
      let host: string | null = null;
      if (invite) {
        let game;
        try {
          game = await verifyGame(invite);
        } catch (error) {
          if (!(error instanceof ServerError) || error.status !== 401) {
            throw error;
          }
        }
        if (run !== this.#run) {
          return;
        }
        if (game?.status !== 'WAITING_FOR_GUEST_TO_JOIN') {
          this.#rejectInvite(!game ? 'not_found' : game.status === 'CLOSED' ? 'ended' : 'full');
          return;
        }
        host = game.host_display_name;
      }
      this.#show({ name: 'username', host, expired });
      if (expired) {
        this.#announce(EXPIRED);
      }
    });
  }

  // Returns whether the name was accepted.
  async submitUsername(input: string): Promise<boolean> {
    if (this.busy) {
      return true;
    }
    const run = this.#run;
    const name = input.trim();
    this.usernameError = usernameProblem(name);
    if (this.usernameError) {
      return false;
    }
    this.busy = true;
    await this.#attempt(run, async () => {
      try {
        const player = await createPlayer(name);
        if (run === this.#run) {
          savedPlayer.set(player);
          this.#client.enter(player);
        }
      } catch (error) {
        const problems: Record<string, string> = {
          username_exhausted: 'That username is taken. Try another one.',
          invalid_username: USERNAME_HINT,
        };
        const problem = problems[codeOf(error)];
        if (!problem) {
          throw error;
        }
        if (run === this.#run) {
          this.usernameError = problem;
          this.busy = false;
        }
      }
    });
    return this.usernameError === null;
  }

  async #chooseGame(): Promise<Target> {
    const invite = savedInvite.get();
    if (invite) {
      return { ...invite, invite: true };
    }
    let game = savedGame.get();
    if (!game) {
      const run = this.#run;
      game = await createGame(savedPlayer.get()!);
      if (run === this.#run) {
        savedGame.set(game);
      }
    }
    return { ...game, invite: false };
  }

  #rejectInvite(reason: 'full' | 'ended' | 'not_found') {
    savedInvite.clear();
    this.#show({ name: 'bad_invite', reason });
  }

  // Choices between games

  // Joins the saved game, or creates one.
  newGame() {
    const player = savedPlayer.get();
    if (!player) {
      this.#askForUsername();
    } else if (!this.busy) {
      this.busy = true;
      this.#client.enter(player);
    }
  }

  resume(seat: Seat) {
    this.#takeSeat(seat);
    this.start();
  }

  declineInvite() {
    savedInvite.clear();
    this.start();
  }

  // Gives up a game for another one.
  async endOldGame(player: Player, game: Credentials) {
    if (this.busy) {
      return;
    }
    const run = this.#run;
    this.busy = true;
    await this.#attempt(run, async () => {
      await endGame(player, game);
      if (run === this.#run) {
        forgetSeat(player);
        savedPlayer.set(player);
        savedGame.clear();
        this.start();
      }
    });
  }

  // A name belongs to a player, so changing it means becoming a new one. Only
  // offered when nobody else is in our game.
  async changeName() {
    if (this.busy) {
      return;
    }
    const run = ++this.#run;
    const player = savedPlayer.get();
    const game = savedGame.get();
    this.#client.stop();
    this.busy = true;
    await this.#attempt(run, async () => {
      if (player && game) {
        await endGame(player, game);
      }
      if (run === this.#run) {
        this.#forgetPlayer();
        this.#forgetSnapshot();
        await this.#askForUsername();
      }
    });
  }

  // Playing

  choose(move: Move) {
    if (this.view === 'choosing' && this.ready) {
      this.pick = move;
    }
  }

  lockIn() {
    if (this.view === 'choosing' && this.pick) {
      this.#act('game::move', { move: this.pick });
    }
  }

  // Asks for a rematch, or accepts one.
  rematch() {
    this.#act('game::rematch');
  }

  declineRematch() {
    this.#act('game::rematch_decline');
  }

  leave() {
    this.#act('game::leave', {}, () => this.#endGame('you_left'));
  }

  async #act(action: string, payload?: object, done = () => {}) {
    if (!this.ready) {
      return;
    }
    const run = this.#run;
    this.busy = true;
    try {
      await this.#client.act(action, payload);
      if (run === this.#run) {
        done();
      }
      // Stays busy until the snapshot that follows.
    } catch (error) {
      // Either we are out of step with the server, and a fresh snapshot fixes
      // that, or the connection dropped and reconnecting brings one.
      codeOf(error);
      if (run === this.#run) {
        this.#client.refresh();
      }
    }
  }

  #receive(snapshot: Snapshot) {
    const before = this.snapshot?.game_id === snapshot.game_id ? this.snapshot : null;
    if (!before) {
      this.#forgetSnapshot();
    }
    this.snapshot = snapshot;
    this.busy = false;

    if (snapshot.status === 'CLOSED') {
      if (this.screen.name !== 'over') {
        this.#endGame('ended');
      }
      return;
    }

    rememberSeat(savedPlayer.get()!, savedGame.get()!);
    this.online = true;
    this.screen = { name: 'game' };
    this.#trackOpponent(opponent(snapshot)?.connected ?? true);

    // The only way back from our own request to COMPLETE is that they declined.
    let declined = false;
    if (snapshot.status !== 'COMPLETE') {
      this.#declined = false;
    } else if (before && issuedRematch(before) === 'me') {
      declined = true;
      this.#declined = true;
    }
    // A pick belongs to its own round. After a lost connection, one that never
    // arrived can be locked in again.
    if (snapshot.status !== 'ACTIVE' || (before && me(before).locked_in && !me(snapshot).locked_in)) {
      this.pick = null;
    }
    if (before?.status === 'ACTIVE' && hasResult(snapshot) && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.#startReveal(before, snapshot);
    } else if (before && !this.reveal) {
      this.#announce(describeChange(before, snapshot, declined));
    }
  }

  #startReveal(before: Snapshot, after: Snapshot) {
    this.#cancelReveal();
    this.reveal = { before, after, step: 0 };
    for (let step = 1; step <= SHOOT; step++) {
      this.#revealTimers.push(window.setTimeout(() => {
        this.reveal = { before, after, step };
      }, step * REVEAL_BEAT));
    }
    this.#revealTimers.push(window.setTimeout(() => {
      const next = this.#afterReveal;
      this.#cancelReveal();
      // The latest snapshot may also have a request for a rematch.
      this.#announce(describeChange(before, this.snapshot!, false));
      if (next) {
        this.#show(next);
      }
    }, REVEAL_LENGTH));
  }

  #cancelReveal() {
    this.#revealTimers.forEach(clearTimeout);
    this.#revealTimers = [];
    this.#afterReveal = null;
    this.reveal = null;
  }

  #endGame(reason: (Screen & { name: 'over' })['reason']) {
    this.#client.stop();
    forgetSeat(savedPlayer.get()!);
    letGoOfSeat();
    savedGame.clear();
    if (this.reveal && reason === 'left') {
      this.#afterReveal = { name: 'over', reason };
    } else {
      this.#show({ name: 'over', reason });
    }
  }

  #opponentDropped() {
    clearTimeout(this.#offlineTimer);
    this.#offlineTimer = window.setTimeout(() => {
      this.#offlineTimer = undefined;
      this.#setOpponentOffline(true);
    }, OFFLINE_DELAY);
  }

  #trackOpponent(connected: boolean) {
    if (connected) {
      clearTimeout(this.#offlineTimer);
      this.#offlineTimer = undefined;
      this.#setOpponentOffline(false);
    } else if (this.#offlineTimer === undefined) {
      this.#setOpponentOffline(true);
    }
  }

  #setOpponentOffline(offline: boolean) {
    if (offline === this.opponentOffline) {
      return;
    }
    this.opponentOffline = offline;
    if (this.screen.name === 'game' && this.snapshot) {
      const name = opponentName(this.snapshot);
      this.#announce(offline ? `${name} lost connection. The game will wait for them.` : `${name} is back.`);
    }
  }

  #forgetSnapshot() {
    this.#cancelReveal();
    clearTimeout(this.#offlineTimer);
    this.#offlineTimer = undefined;
    this.snapshot = null;
    this.pick = null;
    this.#declined = false;
    this.opponentOffline = false;
  }

  #show(screen: Screen) {
    this.#cancelReveal();
    this.screen = screen;
    this.busy = false;
  }

  #announce(text: string) {
    if (text !== '') {
      // The same text twice in a row wouldn't be read again.
      this.announcement = this.announcement === text ? `${text}\u00a0` : text;
    }
  }

  // Runs steps that need the server, and says so if it can't be reached.
  async #attempt(run: number, steps: () => Promise<void>) {
    try {
      await steps();
    } catch (error) {
      codeOf(error);
      if (run === this.#run) {
        this.#show({ name: 'unreachable' });
      }
    }
  }
}
