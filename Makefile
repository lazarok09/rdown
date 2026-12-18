.PHONY: ui build test install plugin clean

ui:
	cd ui && bun install --frozen-lockfile || bun install
	cd ui && bun run build

build: ui
	cargo build --release

test: ui
	cargo test

install: build
	mkdir -p "$(HOME)/.local/bin"
	cp target/release/rdown "$(HOME)/.local/bin/rdown"
	chmod +x "$(HOME)/.local/bin/rdown"
	@echo "Installed rdown to $(HOME)/.local/bin/rdown"

plugin:
	mkdir -p "$(HOME)/.gemini/config/plugins"
	ln -sfn "$(CURDIR)/plugin/antigravity" "$(HOME)/.gemini/config/plugins/rdown"
	@echo "Linked Antigravity plugin -> $(HOME)/.gemini/config/plugins/rdown"

clean:
	cargo clean
	rm -rf ui/dist
