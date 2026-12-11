# 0009. Distribute through Docker Hub

- Status: Accepted
- Date: 2026-12-11
- Related: spec §2 (non-goals), §9, §12, NFR-5, NFR-8

## Context

Docker extensions are packaged as images, distributed through Docker Hub, and installed either from the Extensions Marketplace inside Docker Desktop or with `docker extension install`. At the time of writing, Docker's documentation says new Marketplace submissions are paused while Docker reviews Marketplace security; updates to existing extensions and private marketplaces are unaffected.

## Decision

Publish the extension image on Docker Hub as `davidealdegheri/why-wont-it-start`, built for `linux/amd64` and `linux/arm64`, tagged with the version and `latest`. Document installation with:

```powershell
docker extension install davidealdegheri/why-wont-it-start:<version>
```

Keep the image valid for the Marketplace anyway: all required labels, passing `docker extension validate`, a test that checks the labels (NFR-8).

## Alternatives considered

- **Wait for the Marketplace to reopen.** Blocks release on a date nobody knows.
- **Distribute only as source.** Makes users build the image themselves; a much bigger barrier.

## Consequences

- Users install with one command from the README instead of one click in Docker Desktop. Some may need to turn off "Allow only extensions distributed through the Docker Marketplace" in Docker Desktop's settings.
- The release process is a multi-arch `docker buildx build --push` plus validation (see `CONTRIBUTING.md`).
- When submissions reopen, submit the existing image; this record is then superseded.
