# Dotfiles management using GNU Stow
DOTFILES ?= $(CURDIR)
BACKUP_DIR ?= $(HOME)/.dotfiles.bak
PACKAGES := aerospace bat direnv fonts ghostty gitconfig lsd mise nvim pi ssh starship tmux wezterm zed zshrc
STOW_FLAGS := --verbose --target=$(HOME) --dir=$(DOTFILES) --no-folding --ignore='(^|/)(node_modules|dist)(/|$$)'

.PHONY: stow unstow restow backup restore help

# Default target
.DEFAULT_GOAL := stow

check-nvim:
	@echo "Checking Neovim configuration..."
	@test -d $(HOME)/.config/nvim || mkdir -p $(HOME)/.config/nvim
	@test -L $(HOME)/.config/nvim/init.lua || echo "Warning: init.lua not linked"


backup:
	@echo "Backing up existing dotfiles..."
	@mkdir -p $(BACKUP_DIR)
	@for file in $(HOME)/.* ; do \
		if [ -f "$$file" ] && [ "$$file" != "$(HOME)/." ] && [ "$$file" != "$(HOME)/.." ]; then \
			cp -rf "$$file" "$(BACKUP_DIR)/" 2>/dev/null || true ; \
		fi \
	done

restore:
	@echo "Restore is manual: inspect $(BACKUP_DIR) and existing destinations first." >&2
	@exit 1

stow:
	@echo "Stowing dotfiles..."
	@stow $(STOW_FLAGS) $(PACKAGES)

unstow:
	@echo "Removing dotfiles..."
	@stow --delete $(STOW_FLAGS) $(PACKAGES)

restow: unstow stow
	@echo "Restowing dotfiles completed"
