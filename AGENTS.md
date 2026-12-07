# herdr-omo

omo as a GUI tab in Herdr. See `README.md` for install, use, and the develop commands.

## Local development: never interrupt the user

The user works in their own Herdr window while you develop. Never touch it.

- Never drive, reload, screenshot, or open tabs in the user's Herdr window. Never stop or restart their `hc` core
  (`hc server stop|restart`).
- Never install a dev build into the user's Herdr home (`~/.config/herdr-app`). `bun src/cli.ts install` writes there
  by default; it also runs `omo install` on the global omo, so ask before running it unscoped.
- When testing UI, run a new Herdr app with its own home and core, and test there:

  ```sh
  export HERDR_APP_HOME=/tmp/herdr-omo-dev/app          # separate window, mods, keys, settings
  export HC_SESSION=herdr-omo-dev                       # separate herdr-core
  export XDG_CONFIG_HOME=/tmp/herdr-omo-dev/xdg-config  # scratch XDG paths, as hc requires for tests
  export XDG_STATE_HOME=/tmp/herdr-omo-dev/xdg-state
  export HERDR_APP_NO_SOUND=1
  mkdir -p "$HERDR_APP_HOME" "$XDG_CONFIG_HOME" "$XDG_STATE_HOME"
  open -g -n -a Herdr --env HERDR_APP_HOME --env HC_SESSION --env XDG_CONFIG_HOME --env XDG_STATE_HOME --env HERDR_APP_NO_SOUND  # -g: don't take focus
  bun src/cli.ts install                                # builds the mod into $HERDR_APP_HOME
  ```

  Drive and inspect it only with that environment set: `herdr-app status`, `herdr-app do ...`,
  `herdr-app check "$HERDR_APP_HOME/mods/omo"`, `herdr-app shot`. These commands pick the window by
  `HERDR_APP_HOME`, so an unset variable means you are talking to the user's window.

- Never use pointer or keyboard automation on the user's display. Use `herdr-app do` and `hc keys|send` against the
  test instance instead.
- When done, quit the test window and stop only the core you started (`HC_SESSION=herdr-omo-dev hc server stop`), then
  remove `/tmp/herdr-omo-dev`.
