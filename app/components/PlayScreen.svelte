<script lang="ts">
  import type { Snapshot } from '../client.ts';
  import { REVEAL_WORDS, SHOOT, type Game } from '../game.svelte.ts';
  import {
    me, MOVE_NAMES, MOVES, opponent, opponentName, resultDetail, resultHeading, roundLine, winner,
  } from '../wording.ts';
  import Arm from './Arm.svelte';
  import Button from './Button.svelte';
  import Hand from './Hand.svelte';
  import PlayerCard from './PlayerCard.svelte';

  let { game, snapshot: latest }: { game: Game; snapshot: Snapshot } = $props();

  const view = $derived(game.view);
  const reveal = $derived(game.reveal);
  // During a reveal, the score stays as it was and later snapshots wait.
  const snapshot = $derived(reveal?.before ?? latest);
  const name = $derived(opponentName(snapshot));

  const playing = $derived(view === 'choosing' || view === 'locked' || view === 'reveal');
  const pick = $derived(me(reveal?.after ?? snapshot).move ?? game.pick);
  const heading = $derived.by(() => {
    switch (view) {
      case 'choosing': return 'Make your move';
      case 'locked': return 'Locked in!';
      case 'reveal': return 'Both locked in';
      default: return resultHeading(snapshot);
    }
  });
  const theirStatus = $derived.by(() => {
    if (view === 'reveal') {
      return 'Ready';
    }
    if (game.opponentOffline) {
      return 'Offline';
    }
    if (playing) {
      return opponent(snapshot)!.locked_in ? 'Ready' : 'Choosing…';
    }
    return view === 'rematch_offered' ? 'Wants a rematch' : 'Online';
  });

  // Whose moves the hands show. Otherwise, both are fists.
  const shown = $derived(reveal?.step === SHOOT ? reveal.after : playing ? null : snapshot);
  const motion = $derived(!reveal ? 'none' : reveal.step === SHOOT ? 'thrust' : 'lift');
  const won = $derived(playing ? null : winner(snapshot));
</script>

<div class="layout">
  <div class="me"><PlayerCard player={me(snapshot)} color="blue" status="You" /></div>
  <div class="them"><PlayerCard player={opponent(snapshot)!} color="orange" status={theirStatus} /></div>
  <div class="heading">
    <h1 class={{ long: heading.length > 20, 'sr-only': reveal }} tabindex="-1" data-focus>{heading}</h1>
    {#if reveal}
      <!-- The countdown is only for the eyes. -->
      <p class="word" aria-hidden="true">{REVEAL_WORDS[reveal.step]}</p>
    {/if}
    <p class="round">{roundLine(snapshot)}</p>
  </div>
  <div class="arms">
    <Arm side="me" move={shown ? me(shown).move ?? 'ROCK' : 'ROCK'} {motion} lost={won === 'opponent'} />
    <Arm side="them" move={shown ? opponent(shown)!.move ?? 'ROCK' : 'ROCK'} {motion} lost={won === 'me'} />
  </div>
  <div class="card panel">
    {#if playing}
      <div class="moves" role="group" aria-label="Your move">
        {#each MOVES as move (move)}
          <button
            type="button"
            aria-pressed={pick === move}
            aria-disabled={view !== 'choosing' || !game.ready}
            onclick={() => game.choose(move)}
          >
            <span class="hand"><Hand {move} /></span>
            {MOVE_NAMES[move]}
          </button>
        {/each}
      </div>
    {:else}
      <p class="detail">{resultDetail(snapshot)}</p>
    {/if}
    <div class="foot">
      {#if view === 'choosing'}
        <div class="wide">
          <Button disabled={!pick || !game.ready} onclick={() => game.lockIn()}>
            {pick ? `Lock in ${MOVE_NAMES[pick].toLowerCase()}` : 'Pick a move first'}
          </Button>
        </div>
      {:else if view === 'locked'}
        <p>{game.opponentOffline ? 'Your game is saved.' : `Waiting for ${name} to choose…`}</p>
      {:else if view === 'reveal'}
        <p>Both locked in</p>
      {:else if view === 'rematch_asked'}
        <p>Waiting for {name} to accept the rematch…</p>
      {:else if view === 'rematch_offered'}
        <Button disabled={!game.ready} onclick={() => game.rematch()}>Accept rematch</Button>
        <Button kind="second" disabled={!game.ready} onclick={() => game.declineRematch()}>Decline</Button>
      {:else if view === 'rematch_declined'}
        <p>{name} declined the rematch.</p>
        <Button disabled={!game.ready} onclick={() => game.rematch()}>Ask again</Button>
      {:else}
        <div class="wide">
          <Button disabled={!game.ready} onclick={() => game.rematch()}>Rematch</Button>
        </div>
      {/if}
    </div>
  </div>
</div>

<style>
  .layout {
    --u: 8px;
    display: grid;
    grid-template: 'me them' auto 'heading heading' auto 'arms arms' auto 'panel panel' auto / 1fr 1fr;
    justify-items: center;
    align-content: center;
    gap: 20px 12px;
    width: min(100%, 560px);
  }
  .me {
    grid-area: me;
    justify-self: start;
    min-width: 0;
  }
  .them {
    grid-area: them;
    justify-self: end;
    min-width: 0;
  }
  .heading {
    grid-area: heading;
    min-width: 0;
    text-align: center;
  }
  .round {
    margin-top: 4px;
    font-size: 15px;
    line-height: 22px;
  }
  h1, .word {
    font-size: 38px;
    line-height: 44px;
  }
  .word {
    min-height: 44px;
    font-family: var(--display);
  }
  /* Usernames can be 32 letters long. */
  h1.long {
    font-size: 24px;
    line-height: 28px;
  }
  .arms {
    grid-area: arms;
    display: flex;
    gap: calc(var(--u) * 3);
  }
  @media (width < 24rem) {
    .layout {
      --u: 7px;
    }
  }

  .panel {
    --u: 5px;
    grid-area: panel;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 14px;
    width: 100%;
    /* The same height with and without the moves. */
    min-height: 214px;
    padding: 16px;
  }
  .moves {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 10px;
  }
  .moves button {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: 9px 0 5px;
    border: 3px solid #d4d4d4;
    border-radius: 10px;
    background: #fff;
    font-size: 16px;
    line-height: 24px;
    font-weight: 700;
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    touch-action: manipulation;
  }
  @media (hover: hover) {
    .moves button:hover {
      background: #f5f5f5;
    }
  }
  .moves [aria-pressed='true'], .moves [aria-pressed='true']:hover {
    border-color: var(--blue);
    background: var(--light-blue);
  }
  .moves [aria-disabled='true'] {
    cursor: default;
  }
  .moves [aria-disabled='true'][aria-pressed='false'] {
    border-color: #e5e5e5;
    background: #f5f5f5;
    color: var(--muted);
  }
  .moves [aria-disabled='true'][aria-pressed='false'] .hand {
    opacity: 0.45;
  }
  .detail {
    font-size: 20px;
    line-height: 28px;
    font-weight: 600;
    text-align: center;
  }
  .foot {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    min-height: 48px;
    font-size: 17px;
    line-height: 24px;
    text-align: center;
    overflow-wrap: anywhere;
  }
  .foot :global(button) {
    padding: 0 14px;
  }
  .wide {
    display: grid;
    flex: 0 1 320px;
  }

  @media (width >= 40rem) and (height >= 50rem) {
    .layout {
      --u: 12px;
    }
  }
  @media (width >= 70rem) {
    .layout {
      --u: 12px;
      grid-template: 'me heading them' auto 'arms arms arms' auto 'panel panel panel' auto / 1fr auto 1fr;
      align-items: center;
      gap: 32px 40px;
      width: min(100%, 1120px);
    }
    h1, .word {
      font-size: 48px;
      line-height: 54px;
    }
    .word {
      min-width: 300px;
      min-height: 54px;
    }
    .panel {
      width: 560px;
      padding: 20px;
    }
  }
  @media (width >= 70rem) and (height >= 52rem) {
    .layout {
      --u: 16px;
      row-gap: 40px;
    }
    .panel {
      --u: 6px;
      min-height: 236px;
    }
  }
</style>
