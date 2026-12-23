<!-- The screens that are only a message and one or two choices. -->
<script lang="ts">
  import type { Game, Screen } from '../game.svelte.ts';
  import { savedGame, savedPlayer } from '../storage.ts';
  import { finalScore, me, opponentName } from '../wording.ts';
  import Button from './Button.svelte';
  import TitleCard from './TitleCard.svelte';

  type NoticeScreen = Exclude<Screen, { name: 'loading' | 'username' | 'game' }>;

  interface Wording {
    heading: string;
    text: string;
    action: [label: string, run: () => void];
    second?: [label: string, run: () => void];
  }

  let { game, screen }: { game: Game; screen: NoticeScreen } = $props();

  // Only depends on the screen. Joining a game saves it first, which must not
  // change a label mid-way.
  const wording = $derived(describe(screen));

  function describe(screen: NoticeScreen): Wording {
    const newGame = () => game.newGame();
    const changeName: Wording['second'] = ['Change name', () => game.changeName()];
    switch (screen.name) {
      case 'over':
        return { ...gameOver(screen.reason), action: ['New game', newGame], second: changeName };
      case 'bad_invite': {
        const hasGame = savedGame.get() !== null;
        const [heading, text] = {
          full: ['This game is full', 'Two people are already playing.'],
          ended: ['This game has ended', ''],
          not_found: ["This link doesn't work", 'It may be incomplete, or the game may have expired.'],
        }[screen.reason];
        return {
          heading,
          text: hasGame ? text : `${text} You can start your own game and invite someone.`.trim(),
          action: [hasGame ? 'Back to your game' : 'Start a new game', newGame],
          second: savedPlayer.get() && !hasGame ? changeName : undefined,
        };
      }
      case 'other_tab':
        return {
          heading: "You're playing in another tab",
          text: 'This game can only be open in one tab at a time.',
          action: ['Play here instead', newGame],
        };
      case 'resume':
        return {
          heading: 'You have an unfinished game',
          text: 'You can go back to it. Starting a new game ends the old one.',
          action: ['Back to your game', () => game.resume(screen.seat)],
          second: ['Start a new game', () => game.endOldGame(screen.seat.player, screen.seat.game)],
        };
      case 'switch':
        return {
          heading: "You're already in a game",
          text: 'Joining this one ends your current game for both players.',
          action: ['Keep playing', () => game.declineInvite()],
          second: ['Leave and join', () => game.endOldGame(screen.player, screen.game)],
        };
      case 'unreachable':
        return {
          heading: "Can't reach the game server",
          text: 'Check your connection and try again.',
          action: ['Try again', () => game.start()],
        };
    }
  }

  function gameOver(reason: (NoticeScreen & { name: 'over' })['reason']) {
    const { snapshot } = game;
    const heading = {
      left: `${snapshot ? opponentName(snapshot) : 'Your opponent'} left the game`,
      you_left: 'You left the game',
      ended: 'This game has ended',
      expired: 'This game expired',
    }[reason];
    // If we were waiting for their move when we lost touch, the round may have
    // finished without us, so our score could be wrong.
    const outdated = reason === 'ended' && snapshot?.status === 'ACTIVE' && me(snapshot).locked_in;
    return { heading, text: snapshot && !outdated ? finalScore(snapshot) : '' };
  }
</script>

<TitleCard>
  <div>
    <h1 tabindex="-1" data-focus>{wording.heading}</h1>
    {#if wording.text}
      <p class="intro">{wording.text}</p>
    {/if}
  </div>
  <div class="actions">
    <Button disabled={game.busy} onclick={wording.action[1]}>{wording.action[0]}</Button>
    {#if wording.second}
      <Button kind="link" disabled={game.busy} onclick={wording.second[1]}>{wording.second[0]}</Button>
    {/if}
  </div>
</TitleCard>

<style>
  h1 {
    font-size: 32px;
  }
  .actions {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
</style>
