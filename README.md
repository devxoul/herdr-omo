# herdr-omo

omo as a GUI tab in [Herdr](https://herdr.dev), with hand-off between the GUI and the omo TUI in the same pane.

## Install

Needs Herdr, omo, and [Bun](https://bun.com).

```sh
bun add -g herdr-omo
homo install
```

`homo install` builds the `omo` mod into Herdr's home (`$HERDR_APP_HOME`, default `~/.config/herdr-app`) and
registers the omo extension that lets a TUI session move into the GUI. Run it again after upgrading; `homo` says when
the installed mod is out of date.

For cmd-t in an omo tab to open a new tab in its folder, add this to Herdr's `keys.json`:

```json
"mod:omo": { "cmd-t": "omo.new-tab" }
```

## Use

```sh
homo                # open the GUI here (in a Herdr terminal, it takes that pane's place)
homo fix the tests  # open it with a first prompt
```

In the GUI, **Open in TUI** hands the session to an omo TUI, and **Back to shell** returns to the shell it replaced.
`/tree`, `/fork`, `/clone`, `/resume` and `/export` work as in the TUI; hover a message to edit, retry, fork from or
label it.

The model and thinking level take omo's TUI keys: ctrl+l picks a model (or `/model`), ctrl+p and ctrl+shift+p cycle
favorite models, and shift+tab cycles the thinking level (or `/thinking`). The footer's model, effort and fast mode are
clickable too. A key Herdr's `keys.json` binds stays Herdr's; bind `omo.select-model`, `omo.next-model`,
`omo.previous-model`, `omo.cycle-thinking` or `omo.toggle-fast` under `"mod:omo"` to use other keys.

## Uninstall

```sh
homo uninstall
bun remove -g herdr-omo
```

## Develop

```sh
bun install
bun src/cli.ts install   # build the mod from this checkout and point omo at it
bun run typecheck && bun run lint && bun run format:check
```
