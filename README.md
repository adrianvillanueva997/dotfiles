# Dotfiles

Generally everything is self-managed by stow. `make stow` does not adopt existing files: resolve conflicts manually before linking. `make restore` deliberately stops so backups can be inspected and restored manually without overwriting existing files. The only exception is the `paccache` systemd timer.

```text
/etc/systemd/system/paccache.timer
sudo systemctl enable paccache.timer
```

## VPS SSH key setup

The SSH config in `ssh/.ssh/config` defines the `vps` alias and expects a private key at `~/.ssh/xiao`. Keys are machine-specific secrets and must not be committed or added to the dotfiles repository. Back up the private key securely if access must survive loss of this machine.

On a new machine, first check for an existing key; **do not overwrite it**:

```sh
ls -l ~/.ssh/xiao ~/.ssh/xiao.pub
```

If those files do not exist and you want a new dedicated key, generate one and choose a passphrase:

```sh
ssh-keygen -t ed25519 -f ~/.ssh/xiao -C "xiao@vps"
```

`~/.ssh/xiao` is the private key; `~/.ssh/xiao.pub` is the public key. Never share the private key or its passphrase. Install the public key on the server using the existing account password:

```sh
ssh-copy-id -i ~/.ssh/xiao.pub vps
```

Verify the server's host-key fingerprint through a trusted channel before accepting it on first connection. Keep your existing session open and test a new connection:

```sh
ssh -o IdentitiesOnly=yes vps
```

A key passphrase prompt is expected; successful login should not require the server account password. Run `exit` to disconnect. The alias requires the SSH config to be installed by the normal dotfiles setup. On a new machine, install that config before using the alias, or use the server address explicitly with `ssh-copy-id`. Do not disable password login until key access and a separate recovery method have been verified.

## Git hooks

Install [prek](https://prek.j178.dev/), Node.js, and [pnpm](https://pnpm.io/),
then run `pnpm install --frozen-lockfile` and `prek install` in this repository.
The hooks run Oxlint with safe fixes on staged JavaScript/TypeScript files and
format staged JavaScript/TypeScript/JSON files with Oxfmt. If a hook changes a
file, review and stage the changes, then commit again. Oxlint may still report
issues it cannot fix automatically. For manual checks and fixes, use `pnpm lint`,
`pnpm lint:fix`, `pnpm format:check`, or `pnpm format`. The Pi extensions keep
their own independent lockfiles.

## Pi diff viewer

The local Doom diff extension needs [pnpm](https://pnpm.io/) and Pi on `PATH`.
From the dotfiles repository root:

```sh
cd pi/.pi/agent/extensions/doom-diff
pnpm install --frozen-lockfile
pnpm build
pnpm test:pi-smoke
```

The smoke test starts an isolated, offline Pi process and does not use a model.
To enable the extension, link the **directory** into `~/.pi/agent/extensions/`
and link `pi/.pi/agent/pi-diff.json` into `~/.pi/agent/pi-diff.json`. Check for
existing files first; do not replace an existing configuration without merging it.
With the repository at `~/proyectos/personal/dotfiles`, the links are:

```sh
mkdir -p ~/.pi/agent/extensions
ln -s ~/proyectos/personal/dotfiles/pi/.pi/agent/extensions/doom-diff ~/.pi/agent/extensions/doom-diff
ln -s ~/proyectos/personal/dotfiles/pi/.pi/agent/pi-diff.json ~/.pi/agent/pi-diff.json
```

Restart Pi or run `/reload`. Rebuild after changing the extension source. The
Stow configuration excludes `node_modules` and `dist`; inspect its dry-run output
before linking on a new machine. See `pi/.pi/agent/extensions/doom-diff/LOCAL.md`
for maintenance notes.

## Pi Doom todo panel

Install and test the local todo extension with pnpm:

```sh
cd pi/.pi/agent/extensions/doom-todo
pnpm install --frozen-lockfile
pnpm test
```

Link the whole directory as `~/.pi/agent/extensions/doom-todo` (check for an
existing path first), and ensure `npm:@juicesharp/rpiv-todo` is not also enabled
in Pi settings. The panel uses `Alt+T` to collapse or expand. See its `LOCAL.md`
for migration and configuration details.
