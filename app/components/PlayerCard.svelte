<script lang="ts">
  import type { PlayerView } from '../client.ts';
  import { splitName } from '../wording.ts';

  interface Props {
    player: PlayerView;
    color: 'blue' | 'orange';
    status: string;
  }

  let { player, color, status }: Props = $props();
  const [name, number] = $derived(splitName(player));
</script>

<section class={color} aria-label={color === 'blue' ? 'You' : 'Opponent'}>
  <div class="who">
    <p class="status">{status}</p>
    <p class="name"><strong>{name}</strong><span class="number">{number}</span></p>
  </div>
  <p class="score">{player.wins}<span class="sr-only">{player.wins === 1 ? ' win' : ' wins'}</span></p>
</section>

<style>
  section {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }
  .status {
    font-size: 14px;
    line-height: 20px;
    font-weight: 600;
  }
  .number {
    display: inline-block; /* keeps the number in one piece */
  }
  .name {
    font-size: 17px;
    line-height: 22px;
    overflow-wrap: anywhere;
  }
  .score {
    font-family: var(--display);
    font-size: 48px;
    line-height: 1;
    color: var(--score, var(--own));
  }
  .blue {
    --own: var(--blue);
  }
  .orange {
    --own: var(--orange);
    text-align: right;
  }
  @media (width >= 70rem) {
    section {
      flex-direction: row;
      align-items: center;
      gap: 24px;
    }
    .orange {
      flex-direction: row-reverse;
    }
    .status {
      font-size: 15px;
      line-height: 22px;
    }
    .name {
      font-size: 21px;
      line-height: 28px;
    }
    .score {
      font-size: 88px;
      line-height: 0.9;
    }
  }
</style>
