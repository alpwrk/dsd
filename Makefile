VERSION := $(shell cat VERSION)

.PHONY: all frontend backend build test clean dev-backend dev-frontend version

all: build

version:
	@echo "DSD v$(VERSION)"

frontend:
	cd frontend && npm install && npm run build

backend:
	cargo build --release

build: frontend backend
	@echo "Built DSD v$(VERSION) -> target/release/dsd"

test:
	cargo test
	cd frontend && npx tsc --noEmit && npm run build

dev-backend:
	cargo run -- --dev

dev-frontend:
	cd frontend && npm run dev

clean:
	cargo clean
	rm -rf frontend/dist
