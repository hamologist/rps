// What this browser remembers: who you are, which game you are in, and an invite
// you have opened.
export interface Credentials {
  id: string;
  secret: string;
}

export interface Player extends Credentials {
  display_name: string;
}

// sessionStorage survives a reload but isn't shared with a new tab, so two tabs
// can be two different players.
function slot<T>(key: string) {
  return {
    get(): T | null {
      const value = sessionStorage.getItem(key);
      return value === null ? null : JSON.parse(value) as T;
    },
    set(value: T) {
      sessionStorage.setItem(key, JSON.stringify(value));
    },
    clear() {
      sessionStorage.removeItem(key);
    },
  };
}

export const savedPlayer = slot<Player>('rps.player');
export const savedGame = slot<Credentials>('rps.game');
export const savedInvite = slot<Credentials>('rps.invite');

// A place in a game, kept in localStorage so that it outlives its tab.
export interface Seat {
  player: Player;
  game: Credentials;
  savedAt: number;
}

const SEAT_PREFIX = 'rps.seat.';
// The backend decides when a game expires. This only stops old seats piling up.
const SEAT_LIFETIME = 7 * 24 * 60 * 60 * 1000;

export function rememberSeat(player: Player, game: Credentials) {
  const seat: Seat = { player, game, savedAt: Date.now() };
  localStorage.setItem(SEAT_PREFIX + player.id, JSON.stringify(seat));
}

export function forgetSeat(player: Credentials) {
  localStorage.removeItem(SEAT_PREFIX + player.id);
}

let releaseSeat = () => {};
let heldSeat: string | null = null;

// Marks a seat as open in this tab, until the tab closes or lets go. It is a lock
// because the browser releases those even when a tab crashes.
export function holdSeat(player: Credentials) {
  const name = SEAT_PREFIX + player.id;
  if (heldSeat === name || !navigator.locks) {
    return;
  }
  letGoOfSeat();
  const abort = new AbortController();
  const released = new Promise<void>((resolve) => {
    releaseSeat = () => {
      abort.abort();
      resolve();
    };
  });
  heldSeat = name;
  // Rejects if we let go while still waiting for another tab's lock.
  navigator.locks.request(name, { signal: abort.signal }, () => released).catch(() => {});
}

export function letGoOfSeat() {
  releaseSeat();
  releaseSeat = () => {};
  heldSeat = null;
}

// The seats that no tab has open, latest first. A seat that is open somewhere is
// left alone, so that a new tab can still be a second player.
export async function closedSeats(): Promise<Seat[]> {
  if (!navigator.locks) {
    return [];
  }
  const { held = [], pending = [] } = await navigator.locks.query();
  const open = new Set([...held, ...pending].map(({ name }) => name));
  const seats: Seat[] = [];
  for (const key of Object.keys(localStorage).filter((key) => key.startsWith(SEAT_PREFIX))) {
    const seat = JSON.parse(localStorage.getItem(key)!) as Seat;
    if (Date.now() - seat.savedAt > SEAT_LIFETIME) {
      localStorage.removeItem(key);
    } else if (!open.has(key)) {
      seats.push(seat);
    }
  }
  return seats.sort((a, b) => b.savedAt - a.savedAt);
}

// The credentials go after the `#`, which browsers don't send to web servers.
export function inviteLink({ id, secret }: Credentials): string {
  const base = location.origin + location.pathname;
  return `${base}#game=${encodeURIComponent(id)}&secret=${encodeURIComponent(secret)}`;
}

// Moves an invite from the address bar to storage. Returns whether there was one.
// A link that lost one of its halves still counts, so that the person is told it
// doesn't work.
export function takeInviteFromAddress(): boolean {
  const params = new URLSearchParams(location.hash.slice(1));
  if (!params.has('game') && !params.has('secret')) {
    return false;
  }
  savedInvite.set({ id: params.get('game') ?? '', secret: params.get('secret') ?? '' });
  history.replaceState(history.state, '', location.pathname + location.search);
  return true;
}
