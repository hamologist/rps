<script lang="ts">
  import { onMount } from 'svelte';
  import InviteScreen from './components/InviteScreen.svelte';
  import LeaveBar from './components/LeaveBar.svelte';
  import Notice from './components/Notice.svelte';
  import PlayScreen from './components/PlayScreen.svelte';
  import UsernameScreen from './components/UsernameScreen.svelte';
  import { Game } from './game.svelte.ts';
  import { opponentName, winner } from './wording.ts';

  const game = new Game();
  onMount(() => game.open());

  const screen = $derived(game.screen);
  const snapshot = $derived(screen.name === 'game' ? game.snapshot : null);

  // Each player has a half of the page, and the winner gets all of it.
  const ground = $derived.by(() => {
    if (!snapshot || game.view === 'reveal') {
      return 'both';
    }
    return { me: 'my-win', opponent: 'their-win', none: 'both' }[winner(snapshot) ?? 'none'];
  });

  const banner = $derived.by(() => {
    if (snapshot && !game.online) {
      return 'Connection lost. Reconnecting…';
    }
    if (snapshot && game.opponentOffline && !game.reveal) {
      return `${opponentName(snapshot)} lost connection. The game will wait for them.`;
    }
    return '';
  });

  // If the focused element disappears with its screen, focus moves to the new
  // screen, so that keyboard and screen reader users keep their place.
  let page: HTMLElement;
  let hadFocus = false;
  $effect.pre(() => {
    game.key;
    hadFocus = page?.contains(document.activeElement) ?? false;
  });
  $effect(() => {
    game.key;
    if (hadFocus && document.activeElement === document.body) {
      page.querySelector<HTMLElement>('[data-focus]')?.focus();
    }
  });
</script>

<svelte:head>
  <title>{snapshot && game.view === 'choosing' ? 'Your move · ' : ''}Rock Paper Scissors</title>
</svelte:head>

<div class="page {ground}" bind:this={page}>
  {#if banner}
    <p class="banner">{banner}</p>
  {/if}
  <div class="body">
    <header class={{ 'in-game': snapshot && game.view !== 'waiting' }}>
      <a href="https://www.hamologist.com">
        <svg
          width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"
          stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"
        >
          <path d="M2 8l9.732-4.866a.6.6 0 01.536 0L22 8M20 11v8a2 2 0 01-2 2H6a2 2 0 01-2-2v-8" />
        </svg>
        Jordan Paris
      </a>
    </header>
    <main>
      {#if screen.name === 'loading'}
        <p class="loading" tabindex="-1" data-focus>Loading…</p>
      {:else if screen.name === 'username'}
        <UsernameScreen {game} host={screen.host} expired={screen.expired} />
      {:else if screen.name !== 'game'}
        <Notice {game} {screen} />
      {:else if snapshot && game.view === 'waiting'}
        <InviteScreen {game} {snapshot} />
      {:else if snapshot}
        <PlayScreen {game} {snapshot} />
      {/if}
    </main>
    {#if snapshot && game.view !== 'reveal'}
      <LeaveBar {game} />
    {:else if snapshot}
      <div class="no-bar"></div>
    {/if}
  </div>
  <p class="sr-only" role="status">{game.announcement}</p>
</div>

<style>
  .page {
    display: flex;
    flex-direction: column;
    min-height: 100dvh;
  }
  .both {
    --ground: linear-gradient(to right, var(--light-blue) 50%, var(--light-orange) 50%);
    background: linear-gradient(to right, var(--side-blue) 50%, var(--side-orange) 50%);
  }
  .my-win, .their-win {
    --score: #fff;
    color: #fff;
  }
  .my-win {
    --ground: var(--blue);
    background: var(--dark-blue);
  }
  .their-win {
    --ground: var(--orange);
    background: var(--dark-orange);
  }

  .banner {
    padding: 12px 20px;
    background: #fef3c7;
    color: #713f12;
    font-size: 16px;
    line-height: 22px;
    text-align: center;
    text-wrap: balance;
    overflow-wrap: anywhere;
  }
  .body {
    position: relative;
    display: flex;
    flex: 1;
    flex-direction: column;
    background: var(--ground);
    overflow-x: clip; /* the arms go past the edges */
  }
  /* A stage with darker sides, or the arms would be very long. */
  @media (width >= 100rem) {
    .body {
      width: 80rem;
      margin: 0 auto;
    }
  }
  header {
    padding: 8px 16px;
  }
  /* A phone has no room for it next to a game. */
  @media (width < 70rem) {
    .in-game {
      display: none;
    }
  }
  a {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    min-height: 48px;
    color: inherit;
    font-size: 17px;
    text-decoration: none;
  }
  a:hover {
    text-decoration: underline;
  }
  a:focus-visible {
    outline-color: currentColor;
  }
  main {
    display: flex;
    flex: 1;
    align-items: center;
    justify-content: center;
    padding: 20px 16px 12px;
  }
  .loading {
    font-size: 17px;
    outline: none;
  }
  /* As tall as LeaveBar, so that nothing moves when a reveal hides it. */
  .no-bar {
    height: calc(48px + max(16px, env(safe-area-inset-bottom)));
  }
  @media (width >= 70rem) {
    .no-bar {
      display: none;
    }
    header {
      padding: 16px 32px;
    }
    main {
      padding: 0 40px 40px;
    }
  }
</style>
