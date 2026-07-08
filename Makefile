.PHONY: build clean release

NAME := tinify
SRC := src/index.ts
DIST := dist

# Set REGISTER_ENABLED=true to enable the `tinify register` subcommand.
# Default: disabled (the command exists but prints "not yet available").
REGISTER_ENABLED ?= false
DEFINES := --define BUILD_REGISTER_ENABLED=$(REGISTER_ENABLED)

build:
	bun build --compile $(DEFINES) $(SRC) --outfile $(DIST)/$(NAME)

release: clean
	mkdir -p $(DIST)
	bun build --compile $(DEFINES) --target=bun-darwin-arm64 $(SRC) --outfile $(DIST)/$(NAME)-darwin-arm64
	bun build --compile $(DEFINES) --target=bun-darwin-x64  $(SRC) --outfile $(DIST)/$(NAME)-darwin-x64
	bun build --compile $(DEFINES) --target=bun-linux-arm64 $(SRC) --outfile $(DIST)/$(NAME)-linux-arm64
	bun build --compile $(DEFINES) --target=bun-linux-x64   $(SRC) --outfile $(DIST)/$(NAME)-linux-x64
	codesign -s - $(DIST)/$(NAME)-darwin-arm64
	codesign -s - $(DIST)/$(NAME)-darwin-x64

clean:
	rm -rf $(DIST)
