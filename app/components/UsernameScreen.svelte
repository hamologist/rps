<script lang="ts">
  import { EXPIRED, type Game } from '../game.svelte.ts';
  import { USERNAME_HINT } from '../wording.ts';
  import Button from './Button.svelte';
  import TitleCard from './TitleCard.svelte';

  let { game, host, expired }: { game: Game; host: string | null; expired: boolean } = $props();

  let username = $state('');
  let input: HTMLInputElement;

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!(await game.submitUsername(username))) {
      input.focus();
    }
  }
</script>

<TitleCard>
  <div>
    <h1 class={host ? 'invited' : 'title'}>{host ? `${host} wants to play Rock Paper Scissors` : 'Rock Paper Scissors'}</h1>
    <p class="intro">
      {expired ? EXPIRED : ''}
      {host ? 'Pick a username to join the game.' : "Pick a username and you'll get a link to play against a friend."}
    </p>
  </div>
  <form onsubmit={submit} novalidate>
    <label for="username">Username</label>
    <input
      class="field"
      id="username"
      type="text"
      autocomplete="username"
      autocapitalize="none"
      spellcheck="false"
      aria-describedby="username-hint"
      aria-invalid={game.usernameError !== null}
      data-focus
      bind:this={input}
      bind:value={username}
      oninput={() => (game.usernameError = null)}
    />
    <p id="username-hint" class={{ error: game.usernameError }}>{game.usernameError ?? USERNAME_HINT}</p>
    <Button type="submit" disabled={game.busy}>{host ? 'Join game' : 'Start a game'}</Button>
  </form>
</TitleCard>

<style>
  .title {
    font-size: clamp(34px, 10vw, 46px);
  }
  .invited {
    font-size: 30px;
  }
  form {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  label {
    font-size: 17px;
    line-height: 26px;
    font-weight: 600;
  }
  #username-hint {
    margin: 2px 0 16px;
    font-size: 15px;
    line-height: 22px;
    color: var(--muted);
  }
  #username-hint.error {
    color: #b91c1c;
    font-weight: 600;
  }
  [aria-invalid='true'] {
    border-color: #b91c1c;
  }
</style>
