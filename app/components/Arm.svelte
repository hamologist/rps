<!-- A player's arm, reaching in from their side of the page or stage. `--u` is the size of
one art pixel, and must be a whole number of pixels to keep them even. -->
<script lang="ts">
  import type { Move } from '../client.ts';
  import { HANDS, HEIGHT, TOP } from '../hands.ts';

  interface Props {
    side: 'me' | 'them';
    move?: Move;
    // `lift` counts down to a reveal, and `thrust` is the reveal.
    motion?: 'none' | 'lift' | 'thrust';
    lost?: boolean;
  }

  let { side, move = 'ROCK', motion = 'none', lost = false }: Props = $props();

  // The widest hand with its cuff. The sleeve sticks out of that, on the left.
  const LEFT = 9;
  const WIDTH = 16;
  // Longer than any screen is wide.
  const SLEEVE = 1000;
</script>

<div class={[side, motion, { lost }]}>
  <svg
    viewBox="{LEFT} {TOP} {WIDTH} {HEIGHT}"
    shape-rendering="crispEdges"
    aria-hidden="true"
    style:width="calc(var(--u) * {WIDTH})"
    style:height="calc(var(--u) * {HEIGHT})"
  >
    <rect x={LEFT - SLEEVE} y="11" width={SLEEVE} height="10" />
    <rect class="sleeve" x={LEFT - SLEEVE} y="12" width={SLEEVE} height="8" />
    <rect x="9" y="11" width="1" height="10" />
    <rect x="10" y="10" width="2" height="12" />
    <rect class="cuff" x="10" y="11" width="2" height="10" />
    {@html HANDS[move]}
  </svg>
</div>

<style>
  .me {
    --sleeve: var(--blue-sleeve);
    --cuff: var(--blue);
  }
  .them {
    --sleeve: var(--orange-sleeve);
    --cuff: var(--orange);
    transform: scaleX(-1);
  }
  svg {
    display: block;
    overflow: visible;
  }
  .sleeve {
    fill: var(--sleeve);
  }
  .cuff {
    fill: var(--cuff);
  }
  .lost {
    opacity: 0.4;
    transition: opacity 200ms;
  }
  .lift svg {
    animation: lift 500ms steps(2, end) 4;
  }
  .thrust svg {
    animation: thrust 160ms steps(2, end);
  }
  @keyframes lift {
    0%, 100% { transform: translateY(0); }
    50% { transform: translateY(calc(var(--u) * -2)); }
  }
  @keyframes thrust {
    from { transform: translateX(calc(var(--u) * -2)); }
    to { transform: translateX(0); }
  }
</style>
