<!-- A card between two arms, for every screen outside a game. -->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import Arm from './Arm.svelte';

  let { children }: { children: Snippet } = $props();
</script>

<div class="layout">
  <div class="me"><Arm side="me" move="ROCK" /></div>
  <div class="them"><Arm side="them" move="SCISSORS" /></div>
  <div class="card content">{@render children()}</div>
</div>

<style>
  .layout {
    --u: 8px;
    display: grid;
    grid-template: 'me them' 'card card' / 1fr 1fr;
    justify-items: center;
    align-items: center;
    gap: 24px 0;
    width: min(100%, 440px);
  }
  .me { grid-area: me; }
  .them { grid-area: them; }
  /* Room between the hands on a narrow phone. */
  @media (width < 24rem) {
    .layout {
      --u: 7px;
    }
  }
  .content {
    grid-area: card;
    display: flex;
    flex-direction: column;
    gap: 22px;
    width: 100%;
    padding: 28px 20px 24px;
  }
  @media (width >= 70rem) {
    .layout {
      --u: 16px;
      grid-template: 'me card them' / auto minmax(0, 440px) auto;
      gap: 40px;
      width: auto;
    }
    .content {
      padding: 40px 32px 32px;
    }
  }
</style>
