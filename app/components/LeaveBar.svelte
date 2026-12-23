<script lang="ts">
  import { tick } from 'svelte';
  import type { Game } from '../game.svelte.ts';
  import Button from './Button.svelte';

  let { game }: { game: Game } = $props();

  let bar: HTMLElement;
  let confirming = $state(false);

  // Moves focus to the button that replaces the one just pressed.
  async function confirm(value: boolean) {
    confirming = value;
    await tick();
    bar.querySelector<HTMLElement>('button:last-of-type')?.focus();
  }
</script>

<div class="bar" bind:this={bar}>
  {#if confirming}
    <p>Leaving ends the game for both of you.</p>
    <div class="choice">
      <Button kind="danger" disabled={!game.ready} onclick={() => game.leave()}>Leave game</Button>
      <Button kind="second" onclick={() => confirm(false)}>Keep playing</Button>
    </div>
  {:else}
    <!-- Nobody else is there yet, so there is nothing to confirm. -->
    <Button
      kind="link"
      disabled={!game.ready}
      onclick={() => (game.view === 'waiting' ? game.leave() : confirm(true))}
    >
      Leave game
    </Button>
  {/if}
</div>

<style>
  .bar {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    padding: 0 20px max(16px, env(safe-area-inset-bottom));
  }
  p {
    font-size: 17px;
    line-height: 24px;
    font-weight: 600;
    text-align: center;
  }
  .choice {
    display: flex;
    gap: 10px;
  }
  @media (width >= 70rem) {
    .bar {
      position: absolute;
      top: 16px;
      right: 32px;
      flex-direction: row;
      gap: 20px;
      padding: 0;
    }
  }
</style>
