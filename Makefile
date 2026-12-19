.PHONY: ui build test install plugin clean

ui:
	cd ui && bun install --frozen-lockfile --ignore-scripts
	cd ui && bun run build

build: ui
	cargo build --release --locked

test: ui
	cargo test --locked

install: build
	mkdir -p "$(HOME)/.local/bin"
	install -m 755 target/release/rdown "$(HOME)/.local/bin/rdown"
	@echo "Installed rdown to $(HOME)/.local/bin/rdown"

plugin:
	mkdir -p "$(HOME)/.gemini/config/plugins"
	ln -sfn "$(CURDIR)/plugin/antigravity" "$(HOME)/.gemini/config/plugins/rdown"
	@echo "Linked Antigravity plugin -> $(HOME)/.gemini/config/plugins/rdown"

clean:
	cargo clean
	rm -rf ui/dist
