<!-- A hand on its own. `--u` is the size of one art pixel, and must be a whole
number of pixels to keep them even. -->
<script lang="ts">
  import type { Move } from '../client.ts';
  import { HANDS, HEIGHT, LEFT, TOP, WIDTHS } from '../hands.ts';

  let { move }: { move: Move } = $props();
  const width = $derived(WIDTHS[move]);
</script>

<svg
  viewBox="{LEFT} {TOP} {width} {HEIGHT}"
  shape-rendering="crispEdges"
  aria-hidden="true"
  style:width="calc(var(--u) * {width})"
  style:height="calc(var(--u) * {HEIGHT})"
>
  {@html HANDS[move]}
</svg>

<style>
  svg {
    display: block;
  }
</style>
